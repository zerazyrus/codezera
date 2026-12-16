import { z } from 'zod'
import { PMS_NO_PROJECT } from '../../../shared/codezera/pms-dashboard-types'
import {
  PMS_SLA_GROUPS,
  PMS_SLA_RESOLUTION_TYPES,
  PMS_SLA_RESULTS,
  PMS_SLA_STEPS,
  type PmsDashboardSla,
  type PmsDashboardSlaDrill,
  type PmsDashboardSlaRow,
  type PmsDashboardSlaStepResult,
  type PmsSlaGroup,
  type PmsSlaStep,
  type PmsSlaStepCounts
} from '../../../shared/codezera/pms-dashboard-sla-types'
import {
  DashboardFiltersSchema,
  ReportPeriodSchema,
  dashboardAction,
  dashboardScope,
  reportFrame
} from './pms-dashboard-scope'
import { pmsUsers } from './pms-queue'
import { pmsField, pmsRecord as record, type PmsRecord } from './pms-records'
import { connectedClient, picklist } from './pms-service'

// Drilldown page size (HelpDesk_TicketDashboardDetail_Model::PAGE_SIZE).
const DRILL_PAGE_SIZE = 20
const PERSON_GROUPS: readonly PmsSlaGroup[] = ['reception', 'verification', 'processing']

const ReportArgsSchema = z.object({
  filters: DashboardFiltersSchema,
  period: ReportPeriodSchema,
  picked: z.string().max(20)
})

const bucket = z.string().min(1).max(20)
const key = z.string().max(300)
const page = z.number().int().min(1)

const DrillArgsSchema = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('sla'),
    filters: DashboardFiltersSchema,
    bucket,
    result: z.enum(['', ...PMS_SLA_RESULTS]),
    step: z.enum(['', ...PMS_SLA_STEPS]),
    overSteps: z.enum(['', ...PMS_SLA_STEPS]).optional(),
    group: z.enum(['', 'reason', ...PMS_SLA_GROUPS]),
    key,
    page
  }),
  z.object({
    source: z.literal('completed'),
    filters: DashboardFiltersSchema,
    bucket,
    group: z.enum(['', 'type']),
    key,
    page
  })
])

const num = (value: unknown): number => Number(value) || 0

function nullableNum(value: unknown): number | null {
  return value === null || value === undefined || value === '' ? null : Number(value)
}

/** Entries of a PHP map, which arrives as a list when its keys happen to be 0..n. */
function entries(value: unknown): [string, unknown][] {
  return value && typeof value === 'object' ? Object.entries(value) : []
}

function stepCounts(value: unknown): PmsSlaStepCounts {
  const raw = record(value)
  return {
    reception: num(raw.reception),
    verification: num(raw.verification),
    processing: num(raw.processing)
  }
}

function stepResult(value: unknown): PmsDashboardSlaStepResult | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const raw = record(value)
  const late = record(raw.late)
  const target = record(raw.target)
  const each = <T>(read: (step: PmsSlaStep) => T): Record<PmsSlaStep, T> =>
    Object.fromEntries(PMS_SLA_STEPS.map((step) => [step, read(step)])) as Record<PmsSlaStep, T>
  return {
    late: each((step) => late[step] === true || late[step] === 1 || late[step] === '1'),
    used: stepCounts(raw.used),
    target: each((step) => nullableNum(target[step])),
    past: stepCounts(raw.past)
  }
}

/** Most past SLA first (a person tab: most late in its own step), then most tickets; the row without a project or user last. */
function sortRows(group: PmsSlaGroup, rows: PmsDashboardSlaRow[]): PmsDashboardSlaRow[] {
  const isPerson = PERSON_GROUPS.includes(group)
  const unset = (row: PmsDashboardSlaRow): number =>
    Number(group !== 'sla_category' && (row.key === '' || row.key === PMS_NO_PROJECT))
  const badness = (row: PmsDashboardSlaRow): number =>
    isPerson ? row.late[group as PmsSlaStep] : row.over
  return rows.toSorted(
    (a, b) =>
      unset(a) - unset(b) ||
      badness(b) - badness(a) ||
      b.total - a.total ||
      a.label.localeCompare(b.label)
  )
}

/** Report → SLA: met and over SLA of the picked period, per step, period, breakdown and reason. */
export async function pmsDashboardSla(input: unknown): Promise<PmsDashboardSla> {
  const args = ReportArgsSchema.parse(input)
  const pms = await connectedClient()
  // A report-only request skips the open tickets, so PMS returns no filter choices; overview brings them.
  const result = await dashboardAction(pms, 'getData', args.filters, {
    sections: ['overview', 'report'],
    report: { view: 'sla', period: args.period, picked: args.picked }
  })
  const report = record(result.report)
  if (!report.sla) {
    throw new Error('PMS could not compute the SLA report; try again in a moment.')
  }
  const sla = record(report.sla)
  const summary = record(sla.summary)
  const groups = record(sla.groups)
  const labels = record(sla.labels)
  const categoryLabels = record(labels.sla_category)
  const reasonLabels = record(labels.reason)
  const hasPeople = PERSON_GROUPS.some((group) => entries(groups[group]).some(([id]) => id !== ''))
  const [scope, users] = await Promise.all([
    dashboardScope(result),
    hasPeople ? pmsUsers() : Promise.resolve([])
  ])
  const names = new Map(users.map((user) => [user.id, user.name]))
  const frame = reportFrame(report, args.period)
  const trend = record(sla.trend)
  const stages = record(sla.stages)
  const overSteps = record(sla.over_steps)
  const resolution = record(sla.resolution)

  const rowLabel = (group: PmsSlaGroup, rowKey: string): string => {
    if (group === 'sla_category') {
      return pmsField(categoryLabels, rowKey) || rowKey
    }
    if (group === 'project') {
      return rowKey
    }
    return rowKey ? (names.get(rowKey) ?? rowKey) : ''
  }

  return {
    scope,
    frame,
    summary: {
      total: num(summary.total),
      over: num(summary.over),
      previousTotal: num(summary.previous_total),
      previousOver: num(summary.previous_over),
      stepped: num(summary.stepped),
      allSteps: num(summary.all_steps),
      metLate: num(summary.met_late),
      overStepped: num(summary.over_stepped)
    },
    trend: frame.buckets.map((entry) => {
      const counts = record(trend[entry])
      return {
        bucket: entry,
        total: num(counts.total),
        over: num(counts.over),
        late: stepCounts(counts.late)
      }
    }),
    groups: Object.fromEntries(
      PMS_SLA_GROUPS.map((group) => [
        group,
        sortRows(
          group,
          entries(groups[group]).map(([rowKey, value]) => {
            const counts = record(value)
            return {
              key: rowKey,
              label: rowLabel(group, rowKey),
              total: num(counts.total),
              over: num(counts.over),
              stepped: num(counts.stepped),
              late: stepCounts(counts.late),
              useMedian: nullableNum(counts.use_median)
            }
          })
        )
      ])
    ) as Record<PmsSlaGroup, PmsDashboardSlaRow[]>,
    reasons: entries(sla.reasons)
      .map(([reason, count]) => ({
        key: reason,
        label: pmsField(reasonLabels, reason) || reason,
        count: num(count)
      }))
      .sort((a, b) => Number(a.key === '') - Number(b.key === '') || b.count - a.count),
    stages: Object.fromEntries(
      PMS_SLA_STEPS.map((step) => {
        const stage = record(stages[step])
        return [
          step,
          {
            total: num(stage.total),
            late: num(stage.late),
            usePercent: nullableNum(stage.use_percent),
            pastMedian: nullableNum(stage.past_median)
          }
        ]
      })
    ) as PmsDashboardSla['stages'],
    overSteps: { late: stepCounts(overSteps), none: num(overSteps['']) },
    resolution: PMS_SLA_RESOLUTION_TYPES.map((type) => {
      const row = record(resolution[type])
      return {
        type,
        total: num(row.total),
        median: nullableNum(row.median),
        within: entries(row.within).map(([days, count]) => ({
          days: Number(days),
          count: num(count)
        }))
      }
    })
  }
}

/** The tickets behind one count of the SLA view, newest completion first. */
export async function pmsDashboardSlaDrill(input: unknown): Promise<PmsDashboardSlaDrill> {
  const args = DrillArgsSchema.parse(input)
  const pms = await connectedClient()
  const drill: PmsRecord =
    args.source === 'sla'
      ? {
          bucket: args.bucket,
          result: args.result,
          step: args.step,
          ...(args.overSteps === undefined ? {} : { over_steps: args.overSteps }),
          group: args.group,
          key: args.key,
          page: args.page
        }
      : { bucket: args.bucket, group: args.group, key: args.key, page: args.page }
  const [result, categories] = await Promise.all([
    dashboardAction(
      pms,
      args.source === 'sla' ? 'getSlaTickets' : 'getCompletedTickets',
      args.filters,
      { drill }
    ),
    picklist('HelpDesk', 'ticketcategories').catch(() => [])
  ])
  const tickets = Array.isArray(result.tickets) ? result.tickets : []
  return {
    rows: tickets.map((entry) => {
      const ticket = record(entry)
      const category = pmsField(ticket, 'ticketcategories')
      return {
        id: pmsField(ticket, 'id'),
        number: pmsField(ticket, 'ticket_no'),
        title: pmsField(ticket, 'title'),
        status: pmsField(ticket, 'status'),
        project: pmsField(ticket, 'project'),
        company: pmsField(ticket, 'company'),
        category: categories.find((option) => option.value === category)?.label ?? category,
        completed: pmsField(ticket, 'completed'),
        slaCategory: pmsField(ticket, 'sla_category'),
        over: pmsField(ticket, 'over_sla') === '1',
        steps: stepResult(ticket.steps)
      }
    }),
    total: num(result.total),
    page: num(result.page) || 1,
    pageSize: DRILL_PAGE_SIZE
  }
}
