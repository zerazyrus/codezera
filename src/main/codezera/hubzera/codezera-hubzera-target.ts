import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'
import {
  scopeSharedFolderWorkspaceKey,
  shareIdOfSharedHostId
} from '../../../shared/workspace/identity/shared-folder-workspace-id'

/** What a Codezera notification click routes with; Hubzera hands it back verbatim to `open`. */
export type CodezeraHubzeraTarget = {
  worktreeId: string
  paneKey: string | null
  isChat: boolean
  /** The WorkspaceIdentity the native click passes to openNotificationClickRoute. */
  workspace: string
}

/** The announced-notification subject: Codezera retires (reads) notifications per this key. */
export function hubzeraNotificationKey(
  request: Pick<NotificationDispatchRequest, 'paneKey' | 'worktreeId'>
): string | null {
  if (request.paneKey) {
    return request.paneKey
  }
  return request.worktreeId ? `worktree:${request.worktreeId}` : null
}

export function hubzeraTargetOf(
  request: NotificationDispatchRequest,
  workspace: string
): CodezeraHubzeraTarget | null {
  if (!request.worktreeId) {
    return null
  }
  // Same scoping as deliverNativeNotification: a shared agent's raw folder id routes to the share row.
  const shareId = shareIdOfSharedHostId(request.workspaceExecutionHostId ?? request.executionHost)
  return {
    worktreeId: shareId
      ? scopeSharedFolderWorkspaceKey(shareId, request.worktreeId)
      : request.worktreeId,
    paneKey: request.paneKey ?? null,
    isChat: request.surface === 'agent-session',
    workspace
  }
}

export function parseHubzeraTarget(value: unknown): CodezeraHubzeraTarget | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const { worktreeId, paneKey, isChat, workspace } = value as Record<string, unknown>
  if (
    typeof worktreeId !== 'string' ||
    !worktreeId ||
    (paneKey !== null && typeof paneKey !== 'string') ||
    typeof isChat !== 'boolean' ||
    typeof workspace !== 'string' ||
    !workspace
  ) {
    return null
  }
  return { worktreeId, paneKey, isChat, workspace }
}
