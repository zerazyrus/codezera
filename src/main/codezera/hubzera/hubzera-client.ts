import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Hubzera app contract v1: the local hub that links Labzera apps with workzera.
const PROTOCOL = 1
const DEFAULT_HUB_URL = 'http://127.0.0.1:7717'
export const HUBZERA_RETRY_MIN_MS = 2_000
export const HUBZERA_RETRY_MAX_MS = 30_000
const SOCKET_OPEN = 1

export type HubzeraSocket = {
  readonly readyState: number
  send(data: string): void
  close(): void
  on(event: 'open' | 'close', listener: () => void): unknown
  on(event: 'message', listener: (data: unknown) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

export type HubzeraTool = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: Record<string, unknown>
}

export type HubzeraClientOptions = {
  app: string
  version: string
  /** Absolute path of the running .app; omitted when not running from a bundle. */
  bundle?: string
  tools: readonly HubzeraTool[]
  /** Returns the tool result, or throws to answer with an error. */
  onCall: (tool: string, args: unknown) => unknown
  createSocket: (url: string) => HubzeraSocket
  readToken?: () => string | null
  url?: string
  log?: (line: string) => void
}

export type HubzeraClient = {
  start: () => void
  stop: () => void
  /** Sends only while the hub has welcomed this app; returns whether it was sent. */
  publish: (topic: string, data: unknown) => boolean
}

export function hubzeraTokenPath(): string {
  return join(homedir(), '.hubzera', 'token')
}

/** Missing or empty token file means Hubzera is not installed. */
export function readHubzeraToken(path = hubzeraTokenPath()): string | null {
  try {
    return readFileSync(path, 'utf8').trim() || null
  } catch {
    return null
  }
}

/** The enclosing .app of a macOS executable (`…/X.app/Contents/MacOS/X`), else undefined. */
export function appBundleOf(executablePath: string): string | undefined {
  const marker = '.app/Contents/MacOS/'
  const at = executablePath.lastIndexOf(marker)
  return at > 0 ? executablePath.slice(0, at + '.app'.length) : undefined
}

export function hubzeraSocketUrl(httpBase = process.env.HUBZERA_URL): string {
  const base = (httpBase?.trim() || DEFAULT_HUB_URL).replace(/\/+$/, '')
  return `${base.replace(/^http/, 'ws')}/v1/apps/ws`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createHubzeraClient(options: HubzeraClientOptions): HubzeraClient {
  const readToken = options.readToken ?? (() => readHubzeraToken())
  const log = options.log ?? ((line: string) => console.warn(line))
  const loggedKinds = new Set<string>()
  let socket: HubzeraSocket | null = null
  let welcomed = false
  let timer: NodeJS.Timeout | null = null
  let retryMs = HUBZERA_RETRY_MIN_MS
  let running = false

  const logOnce = (kind: string, detail: string): void => {
    if (!loggedKinds.has(kind)) {
      loggedKinds.add(kind)
      log(`[hubzera] ${kind}: ${detail}`)
    }
  }

  const send = (frame: unknown): boolean => {
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      return false
    }
    try {
      socket.send(JSON.stringify(frame))
      return true
    } catch (error) {
      logOnce('send-failed', errorMessage(error))
      return false
    }
  }

  const schedule = (delayMs: number): void => {
    if (running && !timer) {
      timer = setTimeout(connect, delayMs)
      timer.unref?.()
    }
  }

  const scheduleRetry = (): void => {
    schedule(retryMs)
    retryMs = Math.min(retryMs * 2, HUBZERA_RETRY_MAX_MS)
  }

  const answerCall = (frame: Record<string, unknown>): void => {
    const { id, tool } = frame
    if (typeof id !== 'string') {
      return
    }
    Promise.resolve()
      .then(() => options.onCall(String(tool), frame.arguments))
      .then(
        (result) => send({ type: 'result', id, result: result ?? { ok: true } }),
        (error: unknown) => send({ type: 'result', id, error: errorMessage(error) })
      )
  }

  const handleFrame = (raw: unknown): void => {
    let frame: unknown
    try {
      frame = JSON.parse(String(raw))
    } catch {
      return
    }
    if (!frame || typeof frame !== 'object') {
      return
    }
    const message = frame as Record<string, unknown>
    if (message.type === 'welcome') {
      welcomed = true
      retryMs = HUBZERA_RETRY_MIN_MS
      send({ type: 'register_tools', tools: options.tools })
    } else if (message.type === 'error') {
      logOnce('rejected', String(message.message))
    } else if (message.type === 'call') {
      answerCall(message)
    }
  }

  function connect(): void {
    timer = null
    if (!running) {
      return
    }
    const token = readToken()
    if (!token) {
      // Why: workzera may install Hubzera later; checking the file is the only work done meanwhile.
      schedule(HUBZERA_RETRY_MAX_MS)
      return
    }
    let current: HubzeraSocket
    try {
      current = options.createSocket(options.url ?? hubzeraSocketUrl())
    } catch (error) {
      logOnce('connect-failed', errorMessage(error))
      scheduleRetry()
      return
    }
    socket = current
    current.on('open', () => {
      send({
        type: 'hello',
        app: options.app,
        token,
        protocol: PROTOCOL,
        version: options.version,
        ...(options.bundle ? { bundle: options.bundle } : {})
      })
    })
    current.on('message', (data: unknown) => {
      if (socket === current) {
        handleFrame(data)
      }
    })
    current.on('error', (error: Error) => logOnce('unreachable', errorMessage(error)))
    current.on('close', () => {
      if (socket !== current) {
        return
      }
      socket = null
      welcomed = false
      scheduleRetry()
    })
  }

  return {
    start: () => {
      if (running) {
        return
      }
      running = true
      retryMs = HUBZERA_RETRY_MIN_MS
      // Why: never do file or network work on the caller's (startup) path.
      schedule(0)
    },
    stop: () => {
      running = false
      welcomed = false
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      const closing = socket
      socket = null
      try {
        closing?.close()
      } catch {
        // Already closed.
      }
    },
    publish: (topic, data) => welcomed && send({ type: 'publish', topic, data })
  }
}
