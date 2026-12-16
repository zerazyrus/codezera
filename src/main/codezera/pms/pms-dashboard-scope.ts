import { z } from 'zod'
import {
  PMS_QUEUE_ROLES,
  type PmsDashboardFilters,
  type PmsDashboardPeriod,
  type PmsDashboardReportFrame,
  type PmsDashboardScope
} from '../../../shared/codezera/pms-dashboard-types'
import type { PmsClient } from './pms-client'
import { pmsField, pmsRecord, type PmsRecord } from './pms-records'
import { picklist } from './pms-service'
import { pmsWebSession } from './pms-web-session'

const values = (max: number) => z.array(z.string().max(max)).max(200)

export const DashboardFiltersSchema = z.object({
  roles: z.array(z.enum(PMS_QUEUE_ROLES)).max(PMS_QUEUE_ROLES.length),
  /** An employee id, or empty for every employee. */
  user: z.union([z.string().regex(/^\d+$/), z.literal('')]).optional(),
  companies: values(300),
  projectTypes: values(100),
  projects: values(300),
  departments: values(300)
})

export const ReportPeriodSchema = z.enum(['week', 'month', 'quarter', 'year'])

/** The `filters` object of the Ticket Dashboard actions; PMS takes every filter as a list, empty for all. */
function requestFilters(filters: PmsDashboardFilters): PmsRecord {
  return {
    roles: filters.roles,
    company: filters.companies,
    project_types: filters.projectTypes,
    project: filters.projects,
    department: filters.departments,
    ...(filters.user === undefined ? {} : { user: filters.user })
  }
}

/** One `HelpDesk/TicketDashboard` action under the filters; `extra` adds sections or drilldown params. */
export async function dashboardAction(
  pms: PmsClient,
  mode: 'getData' | 'getCompletedTickets' | 'getInflowTickets' | 'getSlaTickets' | 'getKpiTurns',
  filters: PmsDashboardFilters,
  extra: PmsRecord
): Promise<PmsRecord> {
  return pmsWebSession(pms).action({
    module: 'HelpDesk',
    action: 'TicketDashboard',
    mode,
    params: JSON.stringify({ filters: requestFilters(filters), ...extra })
  })
}

/** A PMS list, which PHP sends as an object when its keys are not 0..n. */
export function pmsStrings(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? Object.values(value)
      : []
  return list.map(String)
}

/** The kept filter values and the choices `getData` returns next to every full load. */
export async function dashboardScope(result: PmsRecord): Promise<PmsDashboardScope> {
  const filters = pmsRecord(result.filters)
  const kept = pmsRecord(filters.values)
  const options = pmsRecord(filters.options)
  const typeLabels = await picklist('HelpDesk', 'helpdesk_project_type').catch(() => [])
  return {
    kept: {
      companies: pmsStrings(kept.company),
      projectTypes: pmsStrings(kept.project_types),
      projects: pmsStrings(kept.project),
      departments: pmsStrings(kept.department)
    },
    companies: pmsStrings(options.companies),
    projectTypes: pmsStrings(options.project_types).map(
      (value) =>
        typeLabels.find((option) => option.value === value) ?? { value, label: value, color: null }
    ),
    projects: pmsStrings(options.projects),
    departments: pmsStrings(options.departments)
  }
}

/** The period frame every report view returns (`report.frame`). */
export function reportFrame(
  report: PmsRecord,
  fallback: PmsDashboardPeriod
): PmsDashboardReportFrame {
  const frame = pmsRecord(report.frame)
  const period = ReportPeriodSchema.safeParse(frame.period)
  return {
    period: period.success ? period.data : fallback,
    buckets: pmsStrings(frame.buckets),
    picked: pmsField(frame, 'picked'),
    previous: pmsField(frame, 'previous'),
    cutoff: pmsField(frame, 'cutoff')
  }
}
