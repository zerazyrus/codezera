import { z } from 'zod'
import {
  PMS_KPI_ROLES,
  type PmsDashboardKpi,
  type PmsDashboardKpiDrill,
  type PmsDashboardKpiMine,
  type PmsDashboardKpiRow,
  type PmsKpiCounts,
  type PmsKpiHours,
  type PmsKpiResult,
  type PmsKpiRole
} from '../../../shared/codezera/pms-dashboard-kpi-types'
import {
  DashboardFiltersSchema,
  ReportPeriodSchema,
  dashboardAction,
  dashboardScope,
  reportFrame
} from './pms-dashboard-scope'
import { pmsField, pmsRecord as record, type PmsRecord } from './pms-records'
import { connectedClient } from './pms-service'

// Drill page size (HelpDesk_TicketDashboardDetail_Model::PAGE_SIZE).
const DRILL_PAGE_SIZE = 20

const ReportArgsSchema = z.object({
  filters: DashboardFiltersSchema,
  period: ReportPeriodSchema,
  picked: z.string().max(20)
})

const DrillArgsSchema = z.object({
  filters: DashboardFiltersSchema,
  bucket: z.string().min(1).max(20),
  page: z.number().int().min(1),
  user: z.union([z.string().regex(/^\d+$/), z.literal('')]),
  role: z.enum(['', ...PMS_KPI_ROLES]),
  hours: z.enum(['', 'in', 'out']),
  result: z.enum(['', 'paid', 'threshold', 'excluded']),
  mine: z.boolean()
})

const RESULTS: PmsKpiResult[] = ['paid', 'threshold', 'excluded']

function rows(value: unknown): PmsRecord[] {
  return Array.isArray(value) ? value.map(record) : []
}

function count(row: PmsRecord, key: string): number {
  return Number(row[key]) || 0
}

/** PMS sends null for an amount hidden from the user. */
function amount(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value) || 0
}

function counts(row: PmsRecord): PmsKpiCounts {
  return {
    ticketCount: count(row, 'ticket_count'),
    totalTurns: count(row, 'total_turns'),
    excludedTurns: count(row, 'excluded_turns'),
    thresholdTurns: count(row, 'threshold_turns'),
    paidTurns: count(row, 'paid_turns')
  }
}

function paidByRole(row: PmsRecord, hours: PmsKpiHours): Record<PmsKpiRole, number> {
  return Object.fromEntries(
    PMS_KPI_ROLES.map((role) => [role, count(row, `${hours}_${role}`)])
  ) as Record<PmsKpiRole, number>
}

/** KPI turns separating the user from the next better rank among the filtered people. */
function behind(people: PmsDashboardKpiRow[], meId: string, rank: number): number {
  const mine = people.find((row) => row.userId === meId)
  if (!mine || rank <= 1) {
    return 0
  }
  const ahead = people.filter((row) => row.paidTurns > mine.paidTurns).map((row) => row.paidTurns)
  return ahead.length === 0 ? 0 : Math.min(...ahead) - mine.paidTurns
}

/** Report "KPI CS": paid ticket turns per person in the picked period, the top 20 and the user's own counters. */
export async function pmsDashboardKpi(input: unknown): Promise<PmsDashboardKpi> {
  const args = ReportArgsSchema.parse(input)
  const pms = await connectedClient()
  // A report-only request skips the open tickets, so PMS returns no filter choices; overview brings them.
  const result = await dashboardAction(pms, 'getData', args.filters, {
    sections: ['overview', 'report'],
    report: { view: 'kpi', period: args.period, picked: args.picked }
  })
  const report = record(result.report)
  if (!report.kpi) {
    throw new Error('PMS could not compute the ticket KPI report; try again in a moment.')
  }
  const kpi = record(report.kpi)
  const meId = pms.user?.id ?? ''
  const people: PmsDashboardKpiRow[] = rows(kpi.rows).map((row) => ({
    ...counts(row),
    userId: pmsField(row, 'user_id'),
    name: pmsField(row, 'full_name'),
    department: pmsField(row, 'users_department'),
    departmentLabel: pmsField(row, 'department_label'),
    paid: { in: paidByRole(row, 'in'), out: paidByRole(row, 'out') },
    kpiAmount: amount(row.kpi_amount)
  }))
  const me = record(kpi.me)
  const mine: PmsDashboardKpiMine = {
    ...counts(me),
    rank: count(me, 'rank'),
    behind: behind(people, meId, count(me, 'rank')),
    inHoursTurns: count(me, 'in_hours_turns'),
    outHoursTurns: count(me, 'out_hours_turns'),
    kpiAmount: amount(me.kpi_amount)
  }
  const paysReward = kpi.pays_reward === true
  return {
    scope: await dashboardScope(result),
    frame: reportFrame(report, args.period),
    picked: pmsField(kpi, 'picked'),
    meId,
    paysReward,
    canSeeAmounts: paysReward && kpi.can_see_amounts === true,
    rows: people,
    ranking: rows(kpi.ranking).map((row) => {
      // Avatars are storage paths under the PMS root, served without the session.
      const avatar = pmsField(row, 'avatar').replace(/^\/+/, '')
      return {
        userId: pmsField(row, 'user_id'),
        name: pmsField(row, 'full_name'),
        departmentLabel: pmsField(row, 'department_label'),
        paidTurns: count(row, 'paid_turns'),
        rank: count(row, 'rank'),
        avatar: !avatar || /^https?:\/\//.test(avatar) ? avatar : `${pms.account.baseUrl}/${avatar}`
      }
    }),
    me: mine
  }
}

/** One page of the turns behind a KPI count, latest closed first. */
export async function pmsDashboardKpiDrill(input: unknown): Promise<PmsDashboardKpiDrill> {
  const args = DrillArgsSchema.parse(input)
  const pms = await connectedClient()
  const result = await dashboardAction(pms, 'getKpiTurns', args.filters, {
    drill: {
      bucket: args.bucket,
      page: args.page,
      user: args.user ? Number(args.user) : 0,
      role: args.role,
      hours: args.hours,
      result: args.result,
      ...(args.mine ? { mine: 1 } : {})
    }
  })
  const holders = record(result.people)
  return {
    rows: rows(result.tickets).map((turn) => {
      const userId = pmsField(turn, 'user_id')
      const outcome = pmsField(turn, 'result')
      return {
        id: pmsField(turn, 'id'),
        number: pmsField(turn, 'ticket_no'),
        title: pmsField(turn, 'title'),
        status: pmsField(turn, 'status'),
        project: pmsField(turn, 'project'),
        company: pmsField(turn, 'company'),
        userId,
        personName: pmsField(record(holders[userId]), 'name'),
        role: pmsField(turn, 'role'),
        moment: pmsField(turn, 'moment'),
        outOfHours: turn.is_out_hours === true,
        closedAt: pmsField(turn, 'closed_at'),
        price: amount(turn.price),
        result: RESULTS.find((entry) => entry === outcome) ?? 'excluded',
        resultLabel: pmsField(turn, 'result_label'),
        reason: pmsField(turn, 'reason')
      }
    }),
    total: Number(result.total) || 0,
    page: Number(result.page) || 1,
    pageSize: DRILL_PAGE_SIZE
  }
}
