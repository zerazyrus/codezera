import type {
  PmsCreatedRecord,
  PmsCreateTaskResult,
  PmsFieldInfo,
  PmsItemKind,
  PmsProject,
  PmsTimesheetList,
  PmsTimesheetSaveResult
} from '../../shared/codezera/pms-types'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalNonNegativeIntegerFlag, getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  boolFlag,
  call,
  idFlag,
  optionalIdFlag,
  prettyJson,
  recordFields,
  today
} from './codezera-pms-flags'

/** Task flags and the ProjectTask field each one sets. */
const TASK_FLAG_FIELDS = {
  name: 'projecttaskname',
  type: 'projecttasktype',
  status: 'projecttaskstatus',
  priority: 'projecttaskpriority',
  progress: 'projecttaskprogress',
  'start-date': 'startdate',
  'end-date': 'enddate',
  'start-date-plan': 'start_date_plan',
  'end-date-plan': 'end_date_plan'
}

const TICKET_FLAG_FIELDS = {
  title: 'ticket_title',
  category: 'ticketcategories',
  priority: 'ticketpriorities',
  status: 'ticketstatus'
}

async function taskFields(context: HandlerContext): Promise<Record<string, string>> {
  const fields = await recordFields(context, TASK_FLAG_FIELDS)
  const assignee = optionalIdFlag(context, 'assignee')
  if (assignee) {
    fields.assigned_user_id = `Users:${assignee}`
  }
  return fields
}

export function formatTimesheetSave(verb: string, result: PmsTimesheetSaveResult): string {
  const dates = result.taskDates
    ? `\nTask dates: ${result.taskDates.start} → ${result.taskDates.end}`
    : ''
  return `${verb} timesheet ${result.id}.${dates}`
}

function formatTimesheets(list: PmsTimesheetList): string {
  const rows = list.entries.map(
    (entry) =>
      `${entry.id}\t${entry.date}\t${entry.hours}h\t${entry.recordKind} ${entry.recordId}\t${entry.recordLabel}\t${entry.projectLabel}`
  )
  return `${rows.join('\n') || 'No timesheets.'}\nTotal ${list.from} → ${list.to}: ${list.totalHours}h`
}

function formatCreateTask(result: PmsCreateTaskResult): string {
  return result.needs === null
    ? `Created task ${result.taskId}.`
    : `Pass --type with one of: ${result.options.map((option) => option.value).join(', ')}`
}

function formatFields(fields: PmsFieldInfo[]): string {
  return fields
    .map((field) => {
      const flags = [field.type, field.required ? 'required' : '', field.readonly ? 'readonly' : '']
      const head = `${field.name}\t${field.label}\t${flags.filter(Boolean).join(', ')}`
      const options = field.options.map((option) => `\n  ${option.value}\t${option.label}`)
      return head + options.join('')
    })
    .join('\n')
}

function overtimeFlag(context: HandlerContext): boolean | undefined {
  if (boolFlag(context, 'overtime') && boolFlag(context, 'no-overtime')) {
    throw new RuntimeClientError('invalid_argument', 'Use either --overtime or --no-overtime')
  }
  if (boolFlag(context, 'overtime')) {
    return true
  }
  return boolFlag(context, 'no-overtime') ? false : undefined
}

function deleteHandler(kind: PmsItemKind): CommandHandler {
  return async (context) => {
    const response = await call<{ id: string }>(context, 'deleteRecord', {
      kind,
      id: idFlag(context)
    })
    printResult(response, context.json, (result) => `Deleted ${kind} ${result.id}.`)
  }
}

export const CODEZERA_PMS_RECORD_HANDLERS: Record<string, CommandHandler> = {
  'pms ticket create': async (context) => {
    const fields = await recordFields(context, TICKET_FLAG_FIELDS)
    const project = optionalIdFlag(context, 'project')
    if (project) {
      fields.related_project = project
    }
    const response = await call<PmsCreatedRecord>(context, 'createTicket', { fields })
    printResult(response, context.json, (ticket) => `Created ticket ${ticket.id}: ${ticket.url}`)
  },
  'pms ticket delete': deleteHandler('ticket'),
  'pms task create': async (context) => {
    const projectId = optionalIdFlag(context, 'project')
    if (!projectId) {
      throw new RuntimeClientError('invalid_argument', 'Missing --project (see pms project list)')
    }
    const response = await call<PmsCreateTaskResult>(context, 'createTask', {
      projectId,
      fields: await taskFields(context)
    })
    printResult(response, context.json, formatCreateTask)
  },
  'pms task update': async (context) => {
    const response = await call(context, 'updateTask', {
      id: idFlag(context),
      fields: await taskFields(context)
    })
    printResult(response, context.json, prettyJson)
  },
  'pms task delete': deleteHandler('task'),
  'pms project list': async (context) => {
    const response = await call<{ projects: PmsProject[]; nextOffset: number | null }>(
      context,
      'projects',
      {
        search: getOptionalStringFlag(context.flags, 'search') ?? '',
        status: getOptionalStringFlag(context.flags, 'status') ?? null,
        offset: getOptionalNonNegativeIntegerFlag(context.flags, 'offset') ?? 0
      }
    )
    printResult(response, context.json, ({ projects, nextOffset }) => {
      const rows = projects.map((p) => `${p.id}\t${p.status}\t${p.name}`)
      const more = nextOffset === null ? '' : `\n… more with --offset ${nextOffset}`
      return `${rows.join('\n') || 'No projects.'}${more}`
    })
  },
  'pms fields': async (context) => {
    const kind = getOptionalStringFlag(context.flags, 'kind') ?? 'ticket'
    const response = await call<PmsFieldInfo[]>(context, 'fields', {
      kind,
      field: getOptionalStringFlag(context.flags, 'field') ?? null
    })
    printResult(response, context.json, formatFields)
  },
  'pms logtime list': async (context) => {
    const date = getOptionalStringFlag(context.flags, 'date')
    const to = getOptionalStringFlag(context.flags, 'to') ?? date ?? today()
    const owner = getOptionalStringFlag(context.flags, 'owner')
    const response = await call<PmsTimesheetList>(context, 'timesheets', {
      from: getOptionalStringFlag(context.flags, 'from') ?? date ?? to,
      to,
      ...(owner ? { ownerId: owner } : {})
    })
    printResult(response, context.json, formatTimesheets)
  },
  'pms logtime update': async (context) => {
    const response = await call<PmsTimesheetSaveResult>(context, 'updateTimesheet', {
      id: idFlag(context),
      hours: getOptionalNonNegativeIntegerFlag(context.flags, 'hours'),
      minutes: getOptionalNonNegativeIntegerFlag(context.flags, 'minutes'),
      category: getOptionalStringFlag(context.flags, 'category'),
      date: getOptionalStringFlag(context.flags, 'date'),
      description: await readTextOrFileFlag(context.flags, context.cwd, 'body', false),
      overtime: overtimeFlag(context)
    })
    printResult(response, context.json, (result) => formatTimesheetSave('Updated', result))
  },
  'pms logtime delete': async (context) => {
    const response = await call<PmsTimesheetSaveResult>(context, 'deleteTimesheet', idFlag(context))
    printResult(response, context.json, (result) => formatTimesheetSave('Deleted', result))
  }
}
