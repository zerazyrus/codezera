import { app } from 'electron'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult
} from '../../../shared/notifications/notification-settings-types'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import {
  openNotificationClickRoute,
  resolveNotificationClickRoute,
  type NotificationClickRoute
} from '../../ipc/notifications/notification-click-route'
import {
  resolveNotificationWorkspace,
  type NotificationWorkspaceRuntime
} from '../../ipc/notifications/notification-owner-routing'
import { appBundleOf, createHubzeraClient, type HubzeraClient } from './hubzera-client'
import {
  hubzeraNotificationKey,
  hubzeraTargetOf,
  parseHubzeraTarget,
  type CodezeraHubzeraTarget
} from './codezera-hubzera-target'

const OPEN_TOOL = {
  name: 'open',
  description: 'Open one conversation/session in Codezera, as clicking its notification does.',
  inputSchema: {
    type: 'object',
    properties: {
      target: { description: 'The target the app gave with the notification' }
    },
    required: ['target']
  },
  annotations: { readOnlyHint: false }
}

let started = false
let client: HubzeraClient | null = null
/** Keys workzera shows a row for, so reads elsewhere in Codezera send no clears. */
const postedKeys = new Set<string>()

function clickRouteOf(target: CodezeraHubzeraTarget): NotificationClickRoute | null {
  return resolveNotificationClickRoute(
    target.worktreeId,
    target.paneKey ?? undefined,
    target.isChat
  )
}

function openTarget(tool: string, args: unknown): { ok: true } {
  if (tool !== 'open') {
    throw new Error(`Unknown tool: ${tool}`)
  }
  const target =
    args && typeof args === 'object' && 'target' in args ? parseHubzeraTarget(args.target) : null
  const route = target ? clickRouteOf(target) : null
  if (!target || !route) {
    throw new Error('Invalid target')
  }
  openNotificationClickRoute(route, target.workspace as WorkspaceIdentity)
  return { ok: true }
}

/** Links Codezera to Hubzera when its token exists; never blocks or throws. */
export function startCodezeraHubzera(): void {
  // Why: a dev checkout would take over the installed app's hub session; HUBZERA_URL opts in.
  if (started || (!app.isPackaged && !process.env.HUBZERA_URL)) {
    return
  }
  started = true
  void import('ws')
    .then(({ WebSocket }) => {
      client = createHubzeraClient({
        app: 'codezera',
        version: app.getVersion(),
        bundle: process.platform === 'darwin' ? appBundleOf(app.getPath('exe')) : undefined,
        tools: [OPEN_TOOL],
        onCall: openTarget,
        createSocket: (url) => new WebSocket(url, { handshakeTimeout: 10_000 })
      })
      client.start()
      app.once('will-quit', () => {
        client?.stop()
        client = null
      })
    })
    .catch((error: unknown) => console.warn('[hubzera] unavailable:', error))
}

function postDelivered(
  request: NotificationDispatchRequest,
  shown: { title: string; body: string },
  runtime?: NotificationWorkspaceRuntime
): void {
  const key = hubzeraNotificationKey(request)
  const workspace = resolveNotificationWorkspace(request, runtime)
  const target = workspace ? hubzeraTargetOf(request, workspace) : null
  // Same gate as the native click handler: only notifications a click can open.
  if (!client || !key || !target || !clickRouteOf(target)) {
    return
  }
  const sent = client.publish('notification.posted', {
    key,
    title: shown.title,
    body: shown.body,
    who: null,
    photo: null,
    target,
    ts: Date.now()
  })
  if (sent) {
    postedKeys.add(key)
  }
}

/** Mirrors a native notification to Hubzera once it was actually shown. */
export function postToHubzeraWhenDelivered(
  request: NotificationDispatchRequest,
  shown: { title: string; body: string },
  result: NotificationDispatchResult | Promise<NotificationDispatchResult>,
  runtime?: NotificationWorkspaceRuntime
): NotificationDispatchResult | Promise<NotificationDispatchResult> {
  if (!client) {
    return result
  }
  if (result instanceof Promise) {
    void result.then(
      (outcome) => outcome.delivered && postDelivered(request, shown, runtime),
      () => {}
    )
  } else if (result.delivered) {
    postDelivered(request, shown, runtime)
  }
  return result
}

/** The user read this pane/session in Codezera, which retires its macOS notifications. */
export function clearHubzeraNotification(key: string): void {
  if (postedKeys.has(key) && client?.publish('notification.cleared', { key })) {
    postedKeys.delete(key)
  }
}
