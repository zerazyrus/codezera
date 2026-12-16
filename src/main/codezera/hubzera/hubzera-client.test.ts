import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  HUBZERA_RETRY_MAX_MS,
  HUBZERA_RETRY_MIN_MS,
  appBundleOf,
  createHubzeraClient,
  hubzeraSocketUrl,
  type HubzeraClientOptions
} from './hubzera-client'
import {
  hubzeraNotificationKey,
  hubzeraTargetOf,
  parseHubzeraTarget
} from './codezera-hubzera-target'

class FakeSocket extends EventEmitter {
  readyState = 0
  sent: unknown[] = []
  constructor(readonly url: string) {
    super()
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data))
  }
  close(): void {
    this.readyState = 3
    this.emit('close')
  }
  open(): void {
    this.readyState = 1
    this.emit('open')
  }
  receive(frame: unknown): void {
    this.emit('message', Buffer.from(JSON.stringify(frame)))
  }
  drop(): void {
    this.readyState = 3
    this.emit('error', new Error('connect ECONNREFUSED'))
    this.emit('close')
  }
}

const OPEN_TOOL = { name: 'open', description: 'Open', inputSchema: { type: 'object' } }

function setup(overrides: Partial<HubzeraClientOptions> = {}) {
  const sockets: FakeSocket[] = []
  const log = vi.fn()
  const onCall = vi.fn((): unknown => ({ ok: true }))
  const client = createHubzeraClient({
    app: 'codezera',
    version: '1.4.21401',
    bundle: '/Applications/Codezera.app',
    tools: [OPEN_TOOL],
    onCall,
    readToken: () => 'secret',
    url: 'ws://hub.test/v1/apps/ws',
    log,
    createSocket: (url) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    },
    ...overrides
  })
  return { client, sockets, log, onCall }
}

describe('hubzera client', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('says hello, registers tools after welcome, then publishes', async () => {
    const { client, sockets } = setup()
    client.start()
    expect(sockets).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(0)
    const socket = sockets[0]
    expect(socket.url).toBe('ws://hub.test/v1/apps/ws')
    socket.open()
    expect(socket.sent).toEqual([
      {
        type: 'hello',
        app: 'codezera',
        token: 'secret',
        protocol: 1,
        version: '1.4.21401',
        bundle: '/Applications/Codezera.app'
      }
    ])
    expect(client.publish('notification.posted', { key: 'k' })).toBe(false)
    socket.receive({ type: 'welcome', protocol: 1 })
    expect(socket.sent[1]).toEqual({ type: 'register_tools', tools: [OPEN_TOOL] })
    expect(client.publish('notification.cleared', { key: 'k' })).toBe(true)
    expect(socket.sent[2]).toEqual({
      type: 'publish',
      topic: 'notification.cleared',
      data: { key: 'k' }
    })
    socket.receive({ type: 'event', topic: 'x' })
    expect(socket.sent).toHaveLength(3)
    client.stop()
  })

  it('answers calls with the tool result or its error', async () => {
    const { client, sockets, onCall } = setup()
    client.start()
    await vi.advanceTimersByTimeAsync(0)
    const socket = sockets[0]
    socket.open()
    socket.receive({ type: 'welcome', protocol: 1 })
    socket.receive({ type: 'call', id: 'c1', tool: 'open', arguments: { target: { a: 1 } } })
    await vi.advanceTimersByTimeAsync(0)
    expect(onCall).toHaveBeenCalledWith('open', { target: { a: 1 } })
    expect(socket.sent.at(-1)).toEqual({ type: 'result', id: 'c1', result: { ok: true } })
    onCall.mockImplementationOnce(() => {
      throw new Error('Invalid target')
    })
    socket.receive({ type: 'call', id: 'c2', tool: 'open', arguments: {} })
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.sent.at(-1)).toEqual({ type: 'result', id: 'c2', error: 'Invalid target' })
    client.stop()
  })

  it('does nothing without a token, but notices one that appears later', async () => {
    let token: string | null = null
    const { client, sockets, log } = setup({ readToken: () => token })
    client.start()
    await vi.advanceTimersByTimeAsync(HUBZERA_RETRY_MAX_MS * 3)
    expect(sockets).toHaveLength(0)
    expect(log).not.toHaveBeenCalled()
    expect(client.publish('notification.posted', {})).toBe(false)
    token = 'late'
    await vi.advanceTimersByTimeAsync(HUBZERA_RETRY_MAX_MS)
    expect(sockets).toHaveLength(1)
    client.stop()
  })

  it('reconnects with doubling backoff capped at 30 s, logging each failure kind once', async () => {
    const { client, sockets, log } = setup()
    client.start()
    await vi.advanceTimersByTimeAsync(0)
    const delays = [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]
    for (const delay of delays) {
      sockets.at(-1)?.drop()
      const before = sockets.length
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(sockets).toHaveLength(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(sockets).toHaveLength(before + 1)
    }
    expect(log).toHaveBeenCalledTimes(1)

    const socket = sockets.at(-1) as FakeSocket
    socket.open()
    socket.receive({ type: 'welcome', protocol: 1 })
    socket.drop()
    await vi.advanceTimersByTimeAsync(HUBZERA_RETRY_MIN_MS)
    const next = sockets.at(-1) as FakeSocket
    expect(next).not.toBe(socket)
    next.open()
    next.receive({ type: 'welcome', protocol: 1 })
    expect(next.sent).toContainEqual({ type: 'register_tools', tools: [OPEN_TOOL] })
    client.stop()
  })

  it('stops cleanly without reconnecting', async () => {
    const { client, sockets } = setup()
    client.start()
    await vi.advanceTimersByTimeAsync(0)
    client.stop()
    await vi.advanceTimersByTimeAsync(HUBZERA_RETRY_MAX_MS * 2)
    expect(sockets).toHaveLength(1)
    expect(sockets[0].readyState).toBe(3)
  })
})

describe('hubzera helpers', () => {
  it('derives the socket url from HUBZERA_URL', () => {
    expect(hubzeraSocketUrl(undefined)).toBe('ws://127.0.0.1:7717/v1/apps/ws')
    expect(hubzeraSocketUrl('http://127.0.0.1:9000/')).toBe('ws://127.0.0.1:9000/v1/apps/ws')
  })

  it('finds the running .app bundle', () => {
    expect(appBundleOf('/Applications/Codezera Review.app/Contents/MacOS/Codezera Review')).toBe(
      '/Applications/Codezera Review.app'
    )
    expect(appBundleOf('/usr/lib/codezera/codezera')).toBeUndefined()
  })

  it('keys notifications by pane, else by worktree, like the read registry', () => {
    expect(hubzeraNotificationKey({ paneKey: 'tab1:leaf1', worktreeId: 'r::w' })).toBe('tab1:leaf1')
    expect(hubzeraNotificationKey({ worktreeId: 'r::w' })).toBe('worktree:r::w')
    expect(hubzeraNotificationKey({})).toBeNull()
  })

  it('round-trips the open target and rejects malformed ones', () => {
    const target = hubzeraTargetOf(
      { source: 'agent-task-complete', worktreeId: 'r::w', paneKey: 'tab1:leaf1' },
      'local|r::w'
    )
    expect(target).toEqual({
      worktreeId: 'r::w',
      paneKey: 'tab1:leaf1',
      isChat: false,
      workspace: 'local|r::w'
    })
    expect(parseHubzeraTarget(JSON.parse(JSON.stringify(target)))).toEqual(target)
    expect(parseHubzeraTarget({ worktreeId: 'r::w', isChat: false, workspace: 'x' })).toBeNull()
    expect(parseHubzeraTarget('r::w')).toBeNull()
  })
})
