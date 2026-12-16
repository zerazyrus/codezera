import { z } from 'zod'
import type { PmsStatusOption } from '../../../shared/codezera/pms-types'
import {
  PMS_BUG_GROUPS,
  PMS_DASHBOARD_METRICS,
  PMS_DASHBOARD_REPORT_GROUPS,
  PMS_TICKET_TYPES,
  type PmsDashboardBugRow,
  type PmsDashboardCounts,
  type PmsDashboardDrill,
  type PmsDashboardOverview,
  type PmsDashboardPrioritySeries,
  type PmsDashboardReport,
  type PmsDashboardReportGroup,
  type PmsDashboardReportRow,
  type PmsDashboardStanding,
  type PmsTicketType
} from '../../../shared/codezera/pms-dashboard-types'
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

const ReportArgsSchema = z.object({
  filters: DashboardFiltersSchema,
  period: ReportPeriodSchema,
  picked: z.string().max(20)
})

const DrillArgsSchema = z.object({
  filters: DashboardFiltersSchema,
  source: z.enum(['created', 'completed']),
  bucket: z.string().min(1).max(20),
  until: z.string().max(40),
  state: z.enum(['', 'done', 'open', 'overdue']),
  group: z.enum(['', ...PMS_DASHBOARD_REPORT_GROUPS, ...PMS_BUG_GROUPS]),
  key: z.string().max(300),
  page: z.number().int().min(1)
})

function rows(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function counts(value: unknown): PmsDashboardCounts {
  const raw = record(value)
  return Object.fromEntries(
    PMS_DASHBOARD_METRICS.map((metric) => [metric, Number(raw[metric]) || 0])
  ) as PmsDashboardCounts
}

function labelOf(options: PmsStatusOption[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? value
}

async function userNames(ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) {
    return new Map()
  }
  return new Map((await pmsUsers()).map((user) => [user.id, user.name]))
}

/** Ticket Dashboard "Tổng quan": KPI cards, per employee and per project. */
export async function pmsDashboardOverview(input: unknown): Promise<PmsDashboardOverview> {
  const filters = DashboardFiltersSchema.parse(input)
  const pms = await connectedClient()
  const result = await dashboardAction(pms, 'getData', filters, { sections: ['overview'] })
  const overview = record(result.overview)
  const groups = record(overview.groups)
  const groupRows = (key: string): PmsRecord[] => rows(record(groups[key]).rows).map(record)
  const userRows = groupRows('user')
  const [names, scope] = await Promise.all([
    userNames(userRows.map((row) => pmsField(row, 'key'))),
    dashboardScope(result)
  ])
  return {
    scope,
    kpis: counts(overview.kpis),
    byUser: userRows.map((row) => ({
      key: pmsField(row, 'key'),
      label: names.get(pmsField(row, 'key')) ?? pmsField(row, 'key'),
      counts: counts(row.counts),
      chips: rows(row.chips).map((chip) => {
        const [project, count] = rows(chip)
        return { project: String(project ?? ''), count: Number(count) || 0 }
      })
    })),
    byProject: groupRows('project').map((row) => ({
      key: pmsField(row, 'key'),
      label: pmsField(row, 'key'),
      counts: counts(row.counts)
    }))
  }
}

/** A PMS count map; PHP sends one whose keys look like 0..n as a list. */
function countEntries(value: unknown): [string, number][] {
  const map = Array.isArray(value) ? { ...value } : record(value)
  return Object.entries(map).map(([key, count]) => [key, Number(count) || 0])
}

/** Report.js `prioritySeries`: most urgent picklist value at the bottom, values off the picklist after it. */
function prioritySeries(
  options: PmsStatusOption[],
  perBucket: Record<string, number>[]
): PmsDashboardPrioritySeries[] {
  const present = new Set(perBucket.flatMap((counts) => Object.keys(counts)))
  const known = options.map((option) => option.value).toReversed()
  return [...known, ...[...present].filter((value) => !known.includes(value))]
    .filter((value) => present.has(value))
    .map((value) => {
      const option = options.find((entry) => entry.value === value)
      return { value, label: option?.label ?? value, color: option?.color ?? null }
    })
}

/** Report.js `renderCheer`: the next employee ahead by completions (competition ranks), or top 1. */
function standingOf(
  value: unknown,
  me: string | undefined,
  names: Map<string, string>
): PmsDashboardStanding | null {
  const ranked: { id: string; count: number; rank: number }[] = []
  for (const entry of rows(value)) {
    const [id, count] = rows(entry)
    const previous = ranked.at(-1)
    const next = { id: String(id), count: Number(count) || 0, rank: ranked.length + 1 }
    ranked.push(previous && previous.count === next.count ? { ...next, rank: previous.rank } : next)
  }
  if (!me || ranked.length === 0) {
    return null
  }
  const mine = ranked.find((entry) => entry.id === me)
  const count = mine?.count ?? 0
  if ((mine?.rank ?? ranked.length + 1) === 1) {
    return { top: true }
  }
  const ahead = ranked.findLast((entry) => entry.count > count)
  const third = ranked.findLast((entry) => entry.rank <= 3)
  if (!ahead) {
    return null
  }
  return {
    top: false,
    name: names.get(ahead.id) ?? ahead.id,
    rank: ahead.rank,
    behind: ahead.count - count,
    behindTop3: ahead.rank <= 3 || !third ? null : third.count - count
  }
}

/** Ticket Dashboard "Báo cáo" › "Tiếp nhận & hoàn thành": tickets created and completed per period, per project/category/type, and bug origins. */
export async function pmsDashboardReport(input: unknown): Promise<PmsDashboardReport> {
  const args = ReportArgsSchema.parse(input)
  const pms = await connectedClient()
  // A report-only request skips the open tickets, so PMS returns no filter choices; overview brings them.
  const result = await dashboardAction(pms, 'getData', args.filters, {
    sections: ['overview', 'report'],
    report: { view: 'volume', period: args.period, picked: args.picked }
  })
  const report = record(result.report)
  if (!report.inflow || !report.completed) {
    throw new Error('PMS could not compute the ticket report; try again in a moment.')
  }
  const inflow = record(report.inflow)
  const completed = record(report.completed)
  const inflowSummary = record(inflow.summary)
  const completedSummary = record(completed.summary)
  const standingIds = rows(completed.standing).map((entry) => String(rows(entry)[0]))
  const [categoryLabels, priorityOptions, names, scope] = await Promise.all([
    picklist('HelpDesk', 'ticketcategories').catch(() => []),
    picklist('HelpDesk', 'ticketpriorities').catch(() => []),
    userNames(standingIds),
    dashboardScope(result)
  ])
  const frame = reportFrame(report, args.period)

  const groupRows = (group: PmsDashboardReportGroup): PmsDashboardReportRow[] => {
    const created = record(record(inflow.groups)[group])
    const done = record(record(completed.groups)[group])
    return [...new Set([...Object.keys(created), ...Object.keys(done)])].map((key) => {
      const a = record(created[key])
      const b = record(done[key])
      return {
        key,
        label: group === 'category' ? labelOf(categoryLabels, key) : key,
        created: Number(a.created) || 0,
        done: Number(a.done) || 0,
        open: Number(a.open) || 0,
        overdue: Number(a.overdue) || 0,
        completed: Number(b.completed) || 0,
        previousCompleted: Number(b.previous) || 0
      }
    })
  }

  const bugRows = (group: string): PmsDashboardBugRow[] => {
    const labels = record(record(inflow.labels)[group])
    return countEntries(record(inflow.bugs)[group])
      .map(([value, count]) => ({ value, label: pmsField(labels, value) || value, count }))
      .sort((a, b) => Number(a.value === '') - Number(b.value === '') || b.count - a.count)
  }

  const inflowTrend = record(inflow.trend)
  const completedTrend = record(completed.trend)
  const types = record(inflow.types)
  const priorities = record(inflow.priorities)
  const trend = frame.buckets.map((bucket) => {
    const bucketTypes = record(types[bucket])
    return {
      bucket,
      created: Number(inflowTrend[bucket]) || 0,
      completed: Number(completedTrend[bucket]) || 0,
      types: Object.fromEntries(
        PMS_TICKET_TYPES.map((type) => [type, Number(bucketTypes[type]) || 0])
      ) as Record<PmsTicketType, number>,
      priorities: Object.fromEntries(countEntries(priorities[bucket]))
    }
  })

  return {
    scope,
    frame,
    created: Number(inflowSummary.created) || 0,
    previousCreated: Number(inflowSummary.previous_created) || 0,
    open: Number(inflowSummary.open) || 0,
    overdue: Number(inflowSummary.overdue) || 0,
    completed: Number(completedSummary.completed) || 0,
    previousCompleted: Number(completedSummary.previous_completed) || 0,
    trend,
    priorities: prioritySeries(
      priorityOptions,
      trend.map((entry) => entry.priorities)
    ),
    groups: {
      project: groupRows('project'),
      category: groupRows('category'),
      type: groupRows('type')
    },
    bugs: { error_origin: bugRows('error_origin'), error_cause: bugRows('error_cause') },
    standing: standingOf(completed.standing, pms.user?.id, names)
  }
}

/** The tickets behind one count of the report, newest first. */
export async function pmsDashboardDrill(input: unknown): Promise<PmsDashboardDrill> {
  const args = DrillArgsSchema.parse(input)
  const pms = await connectedClient()
  const result = await dashboardAction(
    pms,
    args.source === 'created' ? 'getInflowTickets' : 'getCompletedTickets',
    args.filters,
    {
      drill: {
        bucket: args.bucket,
        until: args.until,
        state: args.state,
        group: args.group,
        key: args.key,
        page: args.page
      }
    }
  )
  return {
    rows: rows(result.tickets).map((entry) => {
      const ticket = record(entry)
      return {
        id: pmsField(ticket, 'id'),
        number: pmsField(ticket, 'ticket_no'),
        title: pmsField(ticket, 'title') || pmsField(ticket, 'ticket_title'),
        status: pmsField(ticket, 'status') || pmsField(ticket, 'ticketstatus'),
        project: pmsField(ticket, 'project')
      }
    }),
    total: Number(result.total) || 0,
    page: Number(result.page) || 1,
    pageSize: DRILL_PAGE_SIZE
  }
}
