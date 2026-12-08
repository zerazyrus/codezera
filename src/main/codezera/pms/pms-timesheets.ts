import { z } from 'zod'
import type {
  PmsTimesheet,
  PmsTimesheetList,
  PmsTimesheetSaveResult
} from '../../../shared/codezera/pms-types'
import type { PmsClient } from './pms-client'
import { dateSpan, pmsField, savedRecordId, type PmsRecord } from './pms-records'
import { connectedClient, DateSchema, getPmsItem, IdSchema } from './pms-service'

// The PMS picklists: hours 0-8, minutes in quarter hours.
const HoursSchema = z.number().int().min(0).max(8)
const MinutesSchema = z
  .number()
  .int()
  .refine((minutes) => [0, 15, 30, 45].includes(minutes), 'Minutes must be 0, 15, 30 or 45.')

const LogTimeArgsSchema = z
  .object({
    kind: z.enum(['ticket', 'task']),
    id: IdSchema,
    hours: HoursSchema,
    minutes: MinutesSchema,
    category: z.string().min(1).max(100),
    date: DateSchema,
    description: z.string().max(5000),
    overtime: z.boolean().default(false)
  })
  .refine((args) => args.hours * 60 + args.minutes > 0, 'Log at least one minute.')

const ListArgsSchema = z
  .object({
    from: DateSchema,
    to: DateSchema,
    /** An employee id, or `all` for everyone; the user's own when absent. */
    ownerId: z.union([IdSchema, z.literal('all')]).optional()
  })
  .refine((args) => args.from <= args.to, '--from must not be after --to.')

const UpdateArgsSchema = z.object({
  id: IdSchema,
  hours: HoursSchema.optional(),
  minutes: MinutesSchema.optional(),
  category: z.string().min(1).max(100).optional(),
  date: DateSchema.optional(),
  description: z.string().max(5000).optional(),
  overtime: z.boolean().optional()
})

// OpenAPI `list` refuses more rows per page.
const LIST_PAGE_SIZE = 100

async function listAll(pms: PmsClient, module: string, filters: PmsRecord[]) {
  const rows: PmsRecord[] = []
  for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
    const payload = await pms.openApi('list', {
      module,
      filters: JSON.stringify(filters),
      offset: String(offset),
      max_rows: String(LIST_PAGE_SIZE),
      sort_column: 'createdtime',
      sort_order: 'ASC'
    })
    const page = Array.isArray(payload.entry_list) ? (payload.entry_list as PmsRecord[]) : []
    rows.push(...page)
    if (page.length < LIST_PAGE_SIZE) {
      return rows
    }
  }
}

function recordKind(row: PmsRecord): PmsTimesheet['recordKind'] {
  if (pmsField(row, 'related_toticket_title_id')) {
    return 'ticket'
  }
  return pmsField(row, 'related_toprojecttaskstatus_id') ? 'task' : 'other'
}

function toTimesheet(row: PmsRecord): PmsTimesheet {
  return {
    id: pmsField(row, 'id').replace(/^\d+x/, ''),
    date: pmsField(row, 'apply_date'),
    hours: Number(pmsField(row, 'total_hours')) || 0,
    recordId: pmsField(row, 'related_to'),
    recordKind: recordKind(row),
    recordLabel: pmsField(row, 'related_to_label'),
    projectLabel: pmsField(row, 'related_project_label'),
    description: pmsField(row, 'description')
  }
}

async function retrieveTimesheet(pms: PmsClient, id: string): Promise<PmsRecord> {
  const payload = await pms.openApi('retrieve', { module: 'CPTimeSheets', record: id })
  const record = (payload.data ?? {}) as PmsRecord
  if (!pmsField(record, 'related_to')) {
    throw new Error(`PMS timesheet ${id} was not found or you cannot view it.`)
  }
  return record
}

/**
 * Sets a task's actual and plan dates to the first and last day of its timesheets. OpenAPI ignores
 * reference ids in list filters but matches the record label, which is not unique, so rows are
 * matched on the id here. Records that are not tasks are left alone.
 */
async function syncTaskDates(
  pms: PmsClient,
  recordId: string,
  recordLabel: string
): Promise<PmsTimesheetSaveResult['taskDates']> {
  const rows = (
    await listAll(pms, 'CPTimeSheets', [{ name: 'related_to', value: recordLabel, operator: 'e' }])
  ).filter((row) => pmsField(row, 'related_to') === recordId)
  const span = dateSpan(rows.map((row) => pmsField(row, 'apply_date')))
  if (!span || !rows.some((row) => recordKind(row) === 'task')) {
    return null
  }
  const task = (await pms.openApi('retrieve', { module: 'ProjectTask', record: recordId }))
    .data as PmsRecord
  const dates: Record<string, string> = {
    startdate: span.start,
    enddate: span.end,
    start_date_plan: span.start,
    end_date_plan: span.end
  }
  if (Object.entries(dates).some(([field, value]) => pmsField(task ?? {}, field) !== value)) {
    await pms.openApi(
      'update',
      { module: 'ProjectTask' },
      { module: 'ProjectTask', record: recordId, data: { ...dates, record: recordId } }
    )
  }
  return span
}

export async function logPmsTime(input: unknown): Promise<PmsTimesheetSaveResult> {
  const args = LogTimeArgsSchema.parse(input)
  const pms = await connectedClient()
  const item = await getPmsItem({ kind: args.kind, id: args.id })
  const data: PmsRecord = {
    related_to: args.id,
    apply_date: args.date,
    cptimesheets_hours: String(args.hours),
    cptimesheets_minutes: String(args.minutes),
    cptimesheets_task: args.category,
    name: `Log ${args.date}`,
    description: args.description.trim() || item.title,
    assigned_user_id: `Users:${pms.user?.id ?? ''}`
  }
  if (args.overtime) {
    data.is_overtime = '1'
  }
  // PMS only derives the project in its web form; reports group timesheets by it.
  if (item.projectId) {
    data.related_project = item.projectId
  }
  const created = await pms.openApi(
    'create',
    { module: 'CPTimeSheets' },
    { module: 'CPTimeSheets', data }
  )
  return {
    id: savedRecordId(created),
    taskDates: args.kind === 'task' ? await syncTaskDates(pms, args.id, item.title) : null
  }
}

export async function pmsLoggedHours(date: unknown): Promise<number> {
  const day = DateSchema.parse(date)
  const pms = await connectedClient()
  const data = await pms.cloudWork({
    RequestAction: 'getTotalTime',
    Params: {
      filters: [
        { name: 'apply_date', value: `${day},${day}`, operator: 'between' },
        { name: 'main_owner_id', value: pms.user?.id ?? '', operator: 'e' }
      ]
    }
  })
  return Number(pmsField(data, 'total')) || 0
}

/** Timesheets between two days, oldest first; mine unless another owner (or `all`) is asked. */
export async function listPmsTimesheets(input: unknown): Promise<PmsTimesheetList> {
  const args = ListArgsSchema.parse(input)
  const pms = await connectedClient()
  const owner = args.ownerId ?? pms.user?.id ?? ''
  const filters: PmsRecord[] = [
    { name: 'apply_date', value: `${args.from},${args.to}`, operator: 'bw' }
  ]
  if (owner !== 'all') {
    filters.push({ name: 'main_owner_id', value: owner, operator: 'e' })
  }
  const entries = (await listAll(pms, 'CPTimeSheets', filters))
    .map(toTimesheet)
    .toSorted((a, b) => a.date.localeCompare(b.date))
  const totalHours = entries.reduce((sum, entry) => sum + entry.hours, 0)
  return { from: args.from, to: args.to, totalHours: Math.round(totalHours * 100) / 100, entries }
}

export async function updatePmsTimesheet(input: unknown): Promise<PmsTimesheetSaveResult> {
  const args = UpdateArgsSchema.parse(input)
  const pms = await connectedClient()
  const record = await retrieveTimesheet(pms, args.id)
  const changes: [string, string | undefined][] = [
    ['cptimesheets_hours', args.hours?.toString()],
    ['cptimesheets_minutes', args.minutes?.toString()],
    ['cptimesheets_task', args.category],
    ['apply_date', args.date],
    ['description', args.description],
    ['is_overtime', args.overtime === undefined ? undefined : String(Number(args.overtime))]
  ]
  const data: Record<string, string> = Object.fromEntries(
    changes.filter((change): change is [string, string] => change[1] !== undefined)
  )
  if (Object.keys(data).length === 0) {
    throw new Error(
      'Nothing to change: pass hours, minutes, category, date, description or overtime.'
    )
  }
  const hours = Number(data.cptimesheets_hours ?? pmsField(record, 'cptimesheets_hours')) || 0
  const minutes = Number(data.cptimesheets_minutes ?? pmsField(record, 'cptimesheets_minutes')) || 0
  if (hours * 60 + minutes <= 0) {
    throw new Error('A timesheet needs at least one minute; delete it instead.')
  }
  await pms.openApi(
    'update',
    { module: 'CPTimeSheets' },
    { module: 'CPTimeSheets', record: args.id, data: { ...data, record: args.id } }
  )
  return {
    id: args.id,
    taskDates: await syncTaskDates(
      pms,
      pmsField(record, 'related_to'),
      pmsField(record, 'related_to_label')
    )
  }
}

export async function deletePmsTimesheet(id: unknown): Promise<PmsTimesheetSaveResult> {
  const timesheetId = IdSchema.parse(id)
  const pms = await connectedClient()
  const record = await retrieveTimesheet(pms, timesheetId)
  await pms.openApi(
    'delete',
    { module: 'CPTimeSheets' },
    { module: 'CPTimeSheets', record: timesheetId }
  )
  return {
    id: timesheetId,
    taskDates: await syncTaskDates(
      pms,
      pmsField(record, 'related_to'),
      pmsField(record, 'related_to_label')
    )
  }
}
