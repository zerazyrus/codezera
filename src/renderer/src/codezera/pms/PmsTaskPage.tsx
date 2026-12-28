import React, { useEffect, useMemo, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { CloudGoIcon } from './CloudGoIcon'
import { useAppStore } from '@/store'
import { translate, usePmsCatalog } from './pms-i18n'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { TaskPageListBands } from '@/components/task-page/ListBands'
import type { TaskPageGroups } from '@/components/task-page/task-page-groups'
import { RailPage, RailPageBody } from '@/components/rail-page/RailPage'
import type { TaskProvider } from '../../../../shared/work-items/task-providers'
import type { PmsItem } from '../../../../shared/codezera/pms-types'
import { PmsItemDrawer } from './pms-item-drawer'
import { PmsItemList } from './pms-item-list'
import { pmsAvailable, pmsFormatHours, usePmsStore } from './pms-store'
import { PMS_INTEGRATION_SECTION_ID } from './PmsIntegrationCard'

/** PMS chip after Orca's GitHub/GitLab/Linear/Jira chips in the Tasks source bar. */
export function PmsTaskSourceButton(): React.JSX.Element | null {
  usePmsCatalog()
  const active = usePmsStore((s) => s.taskPageActive)
  const setTaskPageActive = usePmsStore((s) => s.setTaskPageActive)
  if (!pmsAvailable()) {
    return null
  }
  const label = translate('codezera.pms.title', 'CloudGO PMS')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => setTaskPageActive(true)}
          data-task-source="pms"
          aria-label={label}
          aria-pressed={active}
          className={cn(
            'flex size-6 items-center justify-center rounded-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            active
              ? 'bg-muted text-foreground'
              : 'text-muted-foreground hover:bg-accent hover:text-foreground'
          )}
        >
          <CloudGoIcon className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function NotConnected(): React.JSX.Element {
  const status = usePmsStore((s) => s.status)
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground">
      <CloudGoIcon className="size-8 opacity-50" />
      <p className="text-sm">
        {status?.state === 'error'
          ? translate('codezera.pms.connectionError', 'Cannot reach PMS')
          : translate('codezera.pms.notConnected', 'PMS is not connected')}
      </p>
      {status?.state === 'error' ? <p className="text-xs break-words">{status.message}</p> : null}
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          const state = useAppStore.getState()
          state.openSettingsTarget({
            pane: 'integrations',
            repoId: null,
            sectionId: PMS_INTEGRATION_SECTION_ID
          })
          state.openSettingsPage()
        }}
      >
        {translate('codezera.pms.openSettings', 'Connect in Settings')}
      </Button>
    </div>
  )
}

function PmsTaskContent(): React.JSX.Element {
  const todayHours = usePmsStore((s) => s.todayHours)
  const refreshTodayHours = usePmsStore((s) => s.refreshTodayHours)
  const [openItem, setOpenItem] = useState<PmsItem | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const openRequest = usePmsStore((s) => s.openRequest)
  const setOpenRequest = usePmsStore((s) => s.setOpenRequest)

  useEffect(() => {
    void refreshTodayHours().catch(() => undefined)
  }, [refreshTodayHours])

  // PmsItemList (a child, so its effect runs first) takes the tab; the drawer is taken here.
  useEffect(() => {
    if (openRequest) {
      if (openRequest.item) {
        setOpenItem(openRequest.item)
      }
      setOpenRequest(null)
    }
  }, [openRequest, setOpenRequest])

  const reload = (): void => {
    setReloadKey((key) => key + 1)
    void refreshTodayHours().catch(() => undefined)
  }

  return (
    <div className="mt-3 flex min-h-0 flex-1 overflow-hidden rounded-md border border-border/50 bg-muted/30 shadow-sm">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PmsItemList
          onOpen={setOpenItem}
          reloadKey={reloadKey}
          trailing={
            <>
              {todayHours !== null ? (
                <span
                  className={cn(
                    'rounded-md border px-2 py-0.5 text-xs tabular-nums',
                    todayHours >= 7.5
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-border/60 text-foreground'
                  )}
                  title={translate('codezera.pms.todayHint', 'Hours logged today')}
                >
                  {translate('codezera.pms.today', 'Today {{hours}} / 7h30', {
                    hours: pmsFormatHours(todayHours)
                  })}
                </span>
              ) : null}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={translate('codezera.pms.refresh', 'Refresh')}
                onClick={reload}
              >
                <RefreshCw className="size-4" />
              </Button>
            </>
          }
        />
      </div>
      <PmsItemDrawer item={openItem} onClose={() => setOpenItem(null)} onChanged={reload} />
    </div>
  )
}

/**
 * Replaces the Tasks page body while PMS is the selected source. Orca's source bar is reused with a
 * taskSource no Orca chip matches, and picking an Orca chip hands the page back.
 */
export function useCodezeraTaskPage(groups: TaskPageGroups): React.JSX.Element | null {
  usePmsCatalog()
  const active = usePmsStore((s) => s.taskPageActive) && pmsAvailable()
  const setTaskPageActive = usePmsStore((s) => s.setTaskPageActive)
  const status = usePmsStore((s) => s.status)
  const loadStatus = usePmsStore((s) => s.loadStatus)

  useEffect(() => {
    if (active && !status) {
      void loadStatus()
    }
  }, [active, status, loadStatus])

  const pmsGroups = useMemo<TaskPageGroups>(
    () => ({
      ...groups,
      // Not an Orca provider: keeps every Orca chip and provider control inactive.
      sourceState: {
        ...groups.sourceState,
        taskSource: 'pms' as TaskProvider
      },
      sourceDisplay: {
        ...groups.sourceDisplay,
        taskSourceContextSummary:
          status?.state === 'connected'
            ? {
                label: `${status.userName} · ${status.baseUrl.replace(/^https?:\/\//, '')}`,
                title: status.baseUrl
              }
            : { label: translate('codezera.pms.title', 'CloudGO PMS'), title: '' }
      }
    }),
    [groups, status]
  )

  if (!active) {
    return null
  }
  return (
    <RailPage>
      <div
        onClick={(event) => {
          const btn = (event.target as HTMLElement).closest<HTMLButtonElement>(
            'button[data-task-source]'
          )
          if (btn && btn.dataset.taskSource !== 'pms' && !btn.disabled) {
            setTaskPageActive(false)
          }
        }}
      >
        <TaskPageListBands groups={pmsGroups} />
      </div>
      <RailPageBody className="px-(--rail-page-gutter) pb-4">
        {!status ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          </div>
        ) : status.state === 'connected' ? (
          <PmsTaskContent />
        ) : (
          <NotConnected />
        )}
      </RailPageBody>
    </RailPage>
  )
}
