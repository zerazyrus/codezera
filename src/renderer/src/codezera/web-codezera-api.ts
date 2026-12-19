import type { CodezeraApi } from '../../../preload/api/codezera-bridge'
import { callRuntimeResult } from '../web/runtime/client/web-runtime-calls'
import {
  getClientForEnvironment,
  requireActiveEnvironmentOrNull
} from '../web/runtime/client/web-runtime-session'
import { createWebOrcaImportApi } from './orca-import/web-orca-import-api'

/**
 * Web client answer for Codezera's own features: each desktop IPC channel becomes the runtime
 * method `codezera.invoke { channel, args }`, and channel pushes arrive on `codezera.events`.
 * Only a host that implements them (Zerux) answers; others reply method-not-found.
 */
const RENAMED_CHANNELS: Record<string, string> = {
  'gitGraph.runAction': 'codezera:gitGraph:action'
}
const EVENT_CHANNELS: Record<string, string> = {
  'snippets.onChanged': 'codezera:snippets:changed',
  'sftp.onConfigChanged': 'codezera:sftp:configChanged'
}
const RESUBSCRIBE_DELAY_MS = 2000

type Listener = (...payload: unknown[]) => void
const listeners = new Map<string, Set<Listener>>()
let stream: { unsubscribe: () => void } | null = null
let streamStarting = false

function ensureEventStream(): void {
  const environment = requireActiveEnvironmentOrNull()
  if (stream || streamStarting || !environment || listeners.size === 0) {
    return
  }
  streamStarting = true
  const retry = (): void => {
    stream = null
    setTimeout(ensureEventStream, RESUBSCRIBE_DELAY_MS)
  }
  void Promise.resolve()
    .then(() =>
      getClientForEnvironment(environment).subscribe('codezera.events', null, {
        onResponse: (response) => {
          if (!response.ok) {
            return
          }
          const event = response.result
          if (!event || typeof event !== 'object' || !('channel' in event)) {
            return
          }
          const payload = 'payload' in event && Array.isArray(event.payload) ? event.payload : []
          if (typeof event.channel === 'string') {
            listeners.get(event.channel)?.forEach((listener) => listener(...payload))
          }
        },
        onError: retry,
        onClose: retry
      })
    )
    .then((handle) => {
      stream = handle
    }, retry)
    .finally(() => {
      streamStarting = false
    })
}

function onChannel(channel: string, listener: Listener): () => void {
  const set = listeners.get(channel) ?? new Set()
  set.add(listener)
  listeners.set(channel, set)
  ensureEventStream()
  return () => {
    set.delete(listener)
    if (set.size === 0) {
      listeners.delete(channel)
    }
    if (listeners.size === 0) {
      stream?.unsubscribe()
      stream = null
    }
  }
}

function group(name: string): unknown {
  return new Proxy(
    {},
    {
      // Why: withFallback checks `in` before `get`; without this every call takes its no-op default.
      has: (_target, fn) => typeof fn === 'string',
      get: (_target, fn) => {
        if (typeof fn !== 'string') {
          return undefined
        }
        const key = `${name}.${fn}`
        const eventChannel = EVENT_CHANNELS[key]
        if (eventChannel) {
          return (listener: Listener) => onChannel(eventChannel, listener)
        }
        const channel = RENAMED_CHANNELS[key] ?? `codezera:${name}:${fn}`
        return (...args: unknown[]) => callRuntimeResult('codezera.invoke', { channel, args })
      }
    }
  )
}

export function createWebCodezeraApi(): CodezeraApi {
  return {
    gitGraph: group('gitGraph'),
    ckit: group('ckit'),
    snippets: group('snippets'),
    sftp: group('sftp'),
    pms: group('pms'),
    orcaImport: createWebOrcaImportApi()
  } as CodezeraApi
}
