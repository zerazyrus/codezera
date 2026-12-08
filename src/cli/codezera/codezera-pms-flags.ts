import type { PmsItemKind } from '../../shared/codezera/pms-types'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import type { HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalJsonFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

export function call<T>(context: HandlerContext, action: string, args?: unknown) {
  return context.client.call<T>('codezera.pms', { action, args })
}

export function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

function numericId(raw: string, flag: string): string {
  const id = raw.replace(/^#/, '')
  if (!/^\d+$/.test(id)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${flag} takes a numeric PMS id, got "${id}"`
    )
  }
  return id
}

export function idFlag(context: HandlerContext): string {
  return numericId(getRequiredStringFlag(context.flags, 'id'), 'id')
}

/** A numeric id flag that may be absent, e.g. --project or --assignee. */
export function optionalIdFlag(context: HandlerContext, name: string): string | undefined {
  const raw = getOptionalStringFlag(context.flags, name)
  return raw === undefined ? undefined : numericId(raw, name)
}

export function kindFlag(context: HandlerContext, fallback: PmsItemKind): PmsItemKind {
  const kind = getOptionalStringFlag(context.flags, 'kind') ?? fallback
  if (kind !== 'ticket' && kind !== 'task') {
    throw new RuntimeClientError('invalid_argument', '--kind must be ticket or task')
  }
  return kind
}

export function boolFlag(context: HandlerContext, name: string): boolean {
  const value = context.flags.get(name)
  return value === true || value === 'true'
}

export function fieldsFlag(context: HandlerContext): Record<string, string> {
  const raw = getOptionalJsonFlag(context.flags, 'fields-json')
  if (raw === undefined) {
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RuntimeClientError('invalid_argument', '--fields-json is not valid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RuntimeClientError('invalid_argument', '--fields-json must be a JSON object')
  }
  return Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value)]))
}

/**
 * `--fields-json` plus the named flags mapped to their PMS field (`flag → field`); named flags win.
 * `body` reads --body or --body-file into `description`.
 */
export async function recordFields(
  context: HandlerContext,
  flagFields: Record<string, string>
): Promise<Record<string, string>> {
  const fields = fieldsFlag(context)
  for (const [flag, field] of Object.entries(flagFields)) {
    const value = getOptionalStringFlag(context.flags, flag)
    if (value !== undefined) {
      fields[field] = value
    }
  }
  const description = await readTextOrFileFlag(context.flags, context.cwd, 'body', false)
  if (description !== undefined) {
    fields.description = description
  }
  return fields
}

export function today(): string {
  const now = new Date()
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export async function requiredText(context: HandlerContext, flag: string): Promise<string> {
  return (await readTextOrFileFlag(context.flags, context.cwd, flag, true)) ?? ''
}
