import { z } from 'zod'
import type {
  PmsCreatedRecord,
  PmsCreateTaskResult,
  PmsFieldInfo,
  PmsItemDetail,
  PmsProject
} from '../../../shared/codezera/pms-types'
import type { PmsClient } from './pms-client'
import {
  pmsField,
  pmsRecordUrl,
  savedRecordId,
  taskSaveFields,
  toStatusOptions,
  type PmsRecord
} from './pms-records'
import { connectedClient, getPmsItem, IdSchema, localDate, picklist } from './pms-service'
import { syncTicketOwners, TICKET_ASSIGNMENT_USER_FIELDS } from './pms-ticket-rules'
import { pmsWebSession } from './pms-web-session'

const FieldsSchema = z.record(z.string().regex(/^[a-z0-9_]+$/), z.string().max(20_000))
const KindSchema = z.enum(['ticket', 'task'])

const CreateTicketArgsSchema = z.object({ fields: FieldsSchema })
const CreateTaskArgsSchema = z.object({ projectId: IdSchema, fields: FieldsSchema })
const UpdateTaskArgsSchema = z.object({ id: IdSchema, fields: FieldsSchema })
const DeleteArgsSchema = z.object({ kind: KindSchema, id: IdSchema })
const ProjectsArgsSchema = z.object({
  search: z.string().max(200),
  status: z.string().max(100).nullable(),
  offset: z.number().int().min(0)
})
const FieldsArgsSchema = z.object({
  kind: z.enum(['ticket', 'task', 'logtime', 'project']),
  field: z.string().max(100).nullable()
})

const MODULE = {
  ticket: 'HelpDesk',
  task: 'ProjectTask',
  logtime: 'CPTimeSheets',
  project: 'Project'
}
const PROJECT_PAGE_SIZE = 30

function requireId(id: string, what: string): string {
  if (!id) {
    throw new Error(`PMS did not return the new ${what} id.`)
  }
  return id
}

/**
 * A new HelpDesk ticket. Người tiếp nhận / xác minh / xử lý are user references OpenAPI rejects, so a
 * ticket naming any of them is created through the web SaveAjax, which also takes Assigned To.
 */
export async function createPmsTicket(input: unknown): Promise<PmsCreatedRecord> {
  const { fields } = CreateTicketArgsSchema.parse(input)
  if (!fields.ticket_title?.trim()) {
    throw new Error('A ticket needs a title (ticket_title).')
  }
  const pms = await connectedClient()
  const data = { ...fields }
  for (const field of TICKET_ASSIGNMENT_USER_FIELDS) {
    if (data[field]) {
      data[field] = data[field].trim().replace(/^Users:/, '')
    }
  }
  let id: string
  if (TICKET_ASSIGNMENT_USER_FIELDS.some((field) => data[field])) {
    syncTicketOwners({}, [], data)
    const result = await pmsWebSession(pms).action({
      module: 'HelpDesk',
      action: 'SaveAjax',
      record: '',
      ...data
    })
    id = pmsField(result, '_recordId')
  } else {
    const created = await pms.openApi(
      'create',
      { module: 'HelpDesk' },
      { module: 'HelpDesk', data }
    )
    id = savedRecordId(created)
  }
  return { id: requireId(id, 'ticket'), url: pmsRecordUrl(pms.account.baseUrl, 'ticket', id) }
}

/** A ProjectTask under a project, mine and Open unless the fields say otherwise; status rules set dates. */
export async function createPmsTask(input: unknown): Promise<PmsCreateTaskResult> {
  const { projectId, fields } = CreateTaskArgsSchema.parse(input)
  if (!fields.projecttaskname?.trim()) {
    throw new Error('A task needs a name (projecttaskname).')
  }
  if (!fields.projecttasktype) {
    return { needs: 'taskType', options: await picklist('ProjectTask', 'projecttasktype') }
  }
  const pms = await connectedClient()
  const data = taskSaveFields(
    {
      projecttaskstatus: 'Open',
      projecttaskpriority: 'normal',
      projecttaskprogress: '0%',
      assigned_user_id: `Users:${pms.user?.id ?? ''}`,
      ...fields
    },
    localDate()
  )
  const created = await pms.openApi(
    'create',
    { module: 'ProjectTask' },
    { module: 'ProjectTask', data: { ...data, projectid: projectId } }
  )
  return { needs: null, taskId: requireId(savedRecordId(created), 'task') }
}

export async function updatePmsTask(input: unknown): Promise<PmsItemDetail> {
  const { id, fields } = UpdateTaskArgsSchema.parse(input)
  if (Object.keys(fields).length === 0) {
    throw new Error('Nothing to change on the task.')
  }
  const pms = await connectedClient()
  await pms.openApi(
    'update',
    { module: 'ProjectTask' },
    {
      module: 'ProjectTask',
      record: id,
      data: { ...taskSaveFields(fields, localDate()), record: id }
    }
  )
  return getPmsItem({ kind: 'task', id })
}

export async function deletePmsRecord(input: unknown): Promise<{ id: string }> {
  const { kind, id } = DeleteArgsSchema.parse(input)
  const pms = await connectedClient()
  await pms.openApi('delete', { module: MODULE[kind] }, { module: MODULE[kind], record: id })
  return { id }
}

/** Projects by name (accents matter: "Đầm Vạc" matches, "Dam Vac" does not). */
export async function pmsProjects(
  input: unknown
): Promise<{ projects: PmsProject[]; nextOffset: number | null }> {
  const args = ProjectsArgsSchema.parse(input)
  const pms = await connectedClient()
  const filters: PmsRecord[] = []
  if (args.search.trim()) {
    filters.push({ name: 'projectname', value: args.search.trim(), operator: 'c' })
  }
  if (args.status) {
    filters.push({ name: 'projectstatus', value: args.status, operator: 'e' })
  }
  const payload = await pms.openApi('list', {
    module: 'Project',
    filters: JSON.stringify(filters),
    offset: String(args.offset),
    max_rows: String(PROJECT_PAGE_SIZE),
    sort_column: 'modifiedtime',
    sort_order: 'DESC'
  })
  const rows = Array.isArray(payload.entry_list) ? (payload.entry_list as PmsRecord[]) : []
  return {
    projects: rows.map((row) => {
      const id = pmsField(row, 'id').replace(/^\d+x/, '')
      return {
        id,
        name: pmsField(row, 'projectname'),
        status: pmsField(row, 'projectstatus'),
        url: `${pms.account.baseUrl}/index.php?module=Project&view=Detail&record=${id}`
      }
    }),
    nextOffset: rows.length === PROJECT_PAGE_SIZE ? args.offset + PROJECT_PAGE_SIZE : null
  }
}

function fieldInfo(name: string, raw: PmsRecord, options: unknown): PmsFieldInfo {
  return {
    name,
    label: pmsField(raw, 'label_display') || pmsField(raw, 'label_en') || name,
    type: pmsField(raw, 'field_type'),
    required: pmsField(raw, 'required') === '1',
    readonly: pmsField(raw, 'readonly') === '1',
    options: toStatusOptions(options)
  }
}

/** Field names, labels, types and picklist values of a module, from PMS metadata. */
export async function pmsFields(input: unknown): Promise<PmsFieldInfo[]> {
  const args = FieldsArgsSchema.parse(input)
  const pms: PmsClient = await connectedClient()
  const payload = await pms.openApi('metadata', { module: MODULE[args.kind] })
  const metadata = (payload.metadata ?? {}) as PmsRecord
  const fields = (metadata.field_list ?? {}) as Record<string, PmsRecord>
  const options = (metadata.picklist_options ?? {}) as PmsRecord
  const names = args.field ? [args.field] : Object.keys(fields)
  if (args.field && !fields[args.field]) {
    throw new Error(`${MODULE[args.kind]} has no field "${args.field}".`)
  }
  return names.map((name) => fieldInfo(name, fields[name], options[name]))
}
