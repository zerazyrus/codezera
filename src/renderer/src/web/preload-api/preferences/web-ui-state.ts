import {
  DEFAULT_AGENTS_READ_FILTER,
  normalizeThreadReadFilter
} from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import { normalizeAgentActivityDisplayMode } from '../../../../../shared/agent-status/presentation/agent-activity-display-mode'
import {
  normalizeWorktreeCardProperties,
  getWorktreeCardModeProperties
} from '../../../../../shared/worktree/row-display/card-properties'
import {
  normalizeContextualTourIds,
  type ContextualTourId
} from '../../../../../shared/feature-education/contextual-tours/contextual-tours'

import {
  normalizeFeatureInteractions,
  type FeatureInteractionState
} from '../../../../../shared/feature-education/interactions/feature-interactions'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import {
  omitPairingLocalUiFields,
  type PairedUiState,
  type PairingLocalUiField
} from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { normalizeStatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { normalizeStatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { mergeWorkspaceCleanupUIState } from '../../../../../shared/workspace-cleanup/workspace-cleanup-ui-state'
import { getDefaultUIState } from '../../../../../shared/orca-profiles/constants'
import { pinnedBotUiState } from './paired-bot-ui-state'
import { getStoredSettings } from './web-preferences-store'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { rehostSetupScriptPromptDismissals } from '@/runtime/repo-hooks/setup-script-prompt'
import { UI_STORAGE_KEY, readJson } from '../web-storage'

/**
 * The host keys its own repos `local`; this client keys them `runtime:<environment>`. Host-qualified
 * UI state is rewritten on the way in and out so a choice made on either side holds on both.
 */
export function rehostUiState<T extends { setupScriptPromptDismissedRepoIds?: string[] }>(
  ui: T,
  environmentId: string | undefined,
  direction: 'fromHost' | 'toHost'
): T {
  const entries = ui.setupScriptPromptDismissedRepoIds
  if (!environmentId || !entries) {
    return ui
  }
  const client = toRuntimeExecutionHostId(environmentId)
  const [from, to] =
    direction === 'fromHost' ? [LOCAL_EXECUTION_HOST_ID, client] : [client, LOCAL_EXECUTION_HOST_ID]
  return {
    ...ui,
    setupScriptPromptDismissedRepoIds: rehostSetupScriptPromptDismissals(entries, from, to)
  }
}

export function prepareHostUiUpdates<T extends { setupScriptPromptDismissedRepoIds?: string[] }>(
  updates: T,
  environmentId: string | undefined
): Omit<T, PairingLocalUiField> {
  return rehostUiState(omitPairingLocalUiFields(updates), environmentId, 'toHost')
}

export function mergeWebUIState(
  base: PersistedUIState,
  updates: Partial<PersistedUIState>
): PersistedUIState {
  const { featureInteractionTelemetryBuckets: _reserved, ...safeUpdates } =
    updates as Partial<PersistedUIState> & {
      featureInteractionTelemetryBuckets?: unknown
    }
  void _reserved
  return {
    ...base,
    ...safeUpdates,
    workspaceCleanup: mergeWorkspaceCleanupUIState(
      base.workspaceCleanup,
      safeUpdates.workspaceCleanup
    ),
    worktreeCardProperties: normalizeWorktreeCardProperties(
      safeUpdates.worktreeCardProperties ?? base.worktreeCardProperties
    ),
    _worktreeCardModeDefaulted:
      safeUpdates._worktreeCardModeDefaulted ?? base._worktreeCardModeDefaulted,
    agentActivityDisplayMode: normalizeAgentActivityDisplayMode(
      safeUpdates.agentActivityDisplayMode ?? base.agentActivityDisplayMode
    ),
    usagePercentageDisplay: normalizeUsagePercentageDisplay(
      safeUpdates.usagePercentageDisplay ?? base.usagePercentageDisplay
    ),
    statusBarUsageMode: normalizeStatusBarUsageMode(
      safeUpdates.statusBarUsageMode ?? base.statusBarUsageMode
    ),
    statusBarUsageFormat: normalizeStatusBarUsageFormat(
      safeUpdates.statusBarUsageFormat ?? base.statusBarUsageFormat
    )
  }
}

export function mergeHostWebUIState(
  local: PersistedUIState,
  incoming: PairedUiState,
  environmentId?: string
): PersistedUIState {
  const rehosted = rehostUiState(incoming, environmentId, 'fromHost')
  // All PersistedUIState members are optional; satisfies Record catches newly omitted keys that Pick would accept.
  const pinned = {
    automationHostFilter: local.automationHostFilter,
    hideWorkspacesFromOtherDevices: local.hideWorkspacesFromOtherDevices === true,
    hidePoppedOutWorkspaces: local.hidePoppedOutWorkspaces === true,
    manualRepoOrder: local.manualRepoOrder,
    workspaceHostOrder: local.workspaceHostOrder,
    sidebarOpen: local.sidebarOpen,
    uiZoomLevel: local.uiZoomLevel,
    nativeChatFontSize: undefined,
    activityBarPosition: local.activityBarPosition,
    activityBarOrder: local.activityBarOrder,
    activityBarBotOrder: local.activityBarBotOrder,
    activityBarHidden: local.activityBarHidden,
    showAgentModels: local.showAgentModels === true,
    agentsVisibleHostIds: local.agentsVisibleHostIds,
    agentsFilterRepoIds: local.agentsFilterRepoIds,
    agentsHideWorkspacesFromOtherDevices: local.agentsHideWorkspacesFromOtherDevices === true,
    agentsHideAutomationGeneratedWorkspaces: local.agentsHideAutomationGeneratedWorkspaces === true,
    agentsHideCliCreatedWorkspaces: local.agentsHideCliCreatedWorkspaces === true,
    ...pinnedBotUiState(local),
    agentsShowChildAgents: local.agentsShowChildAgents,
    agentsCompactMode: local.agentsCompactMode,
    agentsShowSearch: local.agentsShowSearch,
    agentsReadFilter: local.agentsReadFilter,
    _agentsReadFilterDefaultedToUnread: local._agentsReadFilterDefaultedToUnread,
    agentsGroupBy: local.agentsGroupBy,
    agentsCollapsedGroups: local.agentsCollapsedGroups,
    activityInboxStatusFilter: local.activityInboxStatusFilter,
    activityClearedAtByPaneKey: local.activityClearedAtByPaneKey,
    manuallyUnreadTurnsByPaneKey: local.manuallyUnreadTurnsByPaneKey,
    teammateActivityMarks: local.teammateActivityMarks,
    wslMovedSectionCollapsed: local.wslMovedSectionCollapsed,
    hiddenWslMovedProjectKeys: local.hiddenWslMovedProjectKeys,
    usageMachine: local.usageMachine
  } satisfies Record<PairingLocalUiField, unknown> & Partial<PersistedUIState>
  return {
    ...mergeWebUIState(local, rehosted),
    ...pinned,
    // Old hosts omit these fields; cached false values must not misclassify them or make strict ui.set reject writes.
    statusBarCompactChangeNoticeDismissed: rehosted.statusBarCompactChangeNoticeDismissed !== false,
    onboardingSettled: rehosted.onboardingSettled !== false,
    localBaseRefSuggestionFirstSkipped: rehosted.localBaseRefSuggestionFirstSkipped !== false
  }
}

export function mergeFeatureInteractionState(
  current: PersistedUIState['featureInteractions'],
  incoming: PersistedUIState['featureInteractions']
): FeatureInteractionState {
  const currentNormalized = normalizeFeatureInteractions(current)
  const incomingNormalized = normalizeFeatureInteractions(incoming)
  const merged: FeatureInteractionState = { ...currentNormalized }
  for (const [id, incomingRecord] of Object.entries(incomingNormalized)) {
    const featureId = id as FeatureInteractionId
    const currentRecord = currentNormalized[featureId]
    merged[featureId] = currentRecord
      ? {
          firstInteractedAt: Math.min(
            currentRecord.firstInteractedAt,
            incomingRecord.firstInteractedAt
          ),
          interactionCount: Math.max(
            currentRecord.interactionCount,
            incomingRecord.interactionCount
          )
        }
      : incomingRecord
  }
  return merged
}

export function mergeContextualTourSeenIds(
  current: PersistedUIState['contextualToursSeenIds'],
  incoming: PersistedUIState['contextualToursSeenIds']
): ContextualTourId[] {
  const merged = new Set<ContextualTourId>(normalizeContextualTourIds(current))
  for (const id of normalizeContextualTourIds(incoming)) {
    merged.add(id)
  }
  return [...merged]
}

export function mergeOsc52ClipboardNoticePending(
  current: PersistedUIState,
  incoming: PairedUiState
): boolean {
  return (
    current.osc52ClipboardDefaultOnNoticePending === true ||
    incoming.osc52ClipboardDefaultOnNoticePending === true
  )
}

type ProjectLocalWebUIState = (stored: Partial<PersistedUIState>) => PersistedUIState

export function readLocalWebUIState(): PersistedUIState
export function readLocalWebUIState<T>(read: (project: ProjectLocalWebUIState) => T): T
export function readLocalWebUIState<T>(
  read?: (project: ProjectLocalWebUIState) => T
): PersistedUIState | T {
  const defaults = getDefaultUIState()
  // Settings migration can arm OSC 52’s UI notice before the UI read.
  const storedSettings = getStoredSettings()
  const base = {
    ...defaults,
    worktreeCardProperties: getWorktreeCardModeProperties(
      storedSettings.compactWorktreeCards ? 'Compact' : 'Default'
    )
  }
  const project: ProjectLocalWebUIState = (stored) => {
    const migrated = stored._agentsReadFilterDefaultedToUnread === true
    return mergeWebUIState(base, {
      ...stored,
      agentsReadFilter: migrated
        ? normalizeThreadReadFilter(stored.agentsReadFilter)
        : DEFAULT_AGENTS_READ_FILTER,
      _agentsReadFilterDefaultedToUnread: true,
      rightSidebarOpen:
        typeof stored.rightSidebarOpen === 'boolean'
          ? stored.rightSidebarOpen
          : storedSettings.rightSidebarOpenByDefault
    })
  }
  return read ? read(project) : project(readJson<Partial<PersistedUIState>>(UI_STORAGE_KEY, {}))
}
