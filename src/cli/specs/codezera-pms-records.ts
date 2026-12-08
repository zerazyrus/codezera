import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

const TASK_FLAGS = [
  'name',
  'type',
  'status',
  'priority',
  'progress',
  'start-date',
  'end-date',
  'start-date-plan',
  'end-date-plan',
  'assignee',
  'body',
  'body-file',
  'fields-json'
]
const TASK_USAGE =
  '[--name <text>] [--type <projecttasktype>] [--status <s>] [--priority low|normal|high|very_high] [--progress <0-100>] [--start-date YYYY-MM-DD] [--end-date YYYY-MM-DD] [--start-date-plan YYYY-MM-DD] [--end-date-plan YYYY-MM-DD] [--assignee <userId>] [--body <text> | --body-file <path|->] [--fields-json <json>]'
const TASK_DATE_NOTE =
  'Plan dates copy the actual ones unless given; the status sets dates and progress it implies (In Progress starts today, Completed ends today at 100%).'

export const CODEZERA_PMS_RECORD_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['pms', 'ticket', 'create'],
    summary: 'Create a ticket',
    usage:
      'codezera pms ticket create --title <text> [--project <projectId>] [--category <c>] [--priority <p>] [--status <s>] [--body <text> | --body-file <path|->] [--fields-json <json>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'title',
      'project',
      'category',
      'priority',
      'status',
      'body',
      'body-file',
      'fields-json'
    ],
    notes: [
      'Người xử lý / xác minh / tiếp nhận go in --fields-json as processing_user_id, verification_user_id, reception_user_id (user ids).'
    ]
  },
  {
    path: ['pms', 'ticket', 'delete'],
    summary: 'Delete a ticket',
    usage: 'codezera pms ticket delete <ticketId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id']
  },
  {
    path: ['pms', 'task', 'create'],
    summary: 'Create a task under a project (mine, Open, normal priority unless set)',
    usage: `codezera pms task create --project <projectId> --name <text> --type <projecttasktype> ${TASK_USAGE} [--json]`,
    allowedFlags: [...GLOBAL_FLAGS, 'project', ...TASK_FLAGS],
    notes: [TASK_DATE_NOTE, 'Without --type the result lists the task types to choose from.']
  },
  {
    path: ['pms', 'task', 'update'],
    summary: 'Change task fields',
    usage: `codezera pms task update <taskId> ${TASK_USAGE} [--json]`,
    allowedFlags: [...GLOBAL_FLAGS, 'id', ...TASK_FLAGS],
    positionalArgs: ['id'],
    notes: [TASK_DATE_NOTE]
  },
  {
    path: ['pms', 'task', 'delete'],
    summary: 'Delete a task',
    usage: 'codezera pms task delete <taskId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id']
  },
  {
    path: ['pms', 'project', 'list'],
    summary: 'Find projects by name (ids for --project)',
    usage: 'codezera pms project list [--search <name>] [--status <s>] [--offset <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'search', 'status', 'offset'],
    notes: ['Accents matter: "Đầm Vạc" matches, "Dam Vac" does not.']
  },
  {
    path: ['pms', 'fields'],
    summary: 'List fields of tickets, tasks, timesheets or projects, with picklist values',
    usage: 'codezera pms fields [--kind ticket|task|logtime|project] [--field <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'kind', 'field'],
    examples: ['codezera pms fields --kind task --field projecttasktype']
  },
  {
    path: ['pms', 'logtime', 'list'],
    summary: 'List timesheets between two days with ids, hours and the record logged on',
    usage:
      'codezera pms logtime list [--date YYYY-MM-DD | --from YYYY-MM-DD --to YYYY-MM-DD] [--owner <userId|all>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'date', 'from', 'to', 'owner'],
    notes: ['Defaults to today; --owner defaults to you.']
  },
  {
    path: ['pms', 'logtime', 'update'],
    summary: 'Change a timesheet',
    usage:
      'codezera pms logtime update <timesheetId> [--hours <n>] [--minutes <n>] [--category <value>] [--date YYYY-MM-DD] [--overtime | --no-overtime] [--body <text> | --body-file <path|->] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'hours',
      'minutes',
      'category',
      'date',
      'overtime',
      'no-overtime',
      'body',
      'body-file'
    ],
    positionalArgs: ['id'],
    notes: ["A task's dates then follow the span of its timesheets."]
  },
  {
    path: ['pms', 'logtime', 'delete'],
    summary: 'Delete a timesheet',
    usage: 'codezera pms logtime delete <timesheetId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: ["A task's dates then follow the span of its remaining timesheets."]
  }
]
