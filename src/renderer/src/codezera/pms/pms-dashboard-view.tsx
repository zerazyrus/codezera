import React, { useCallback, useMemo, useState } from 'react'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/class-names'
import { translate } from './pms-i18n'
import { PmsMultiPicker } from './pms-multi-picker'
import { PmsQueueView } from './pms-queue-view'
import { PmsDashboardOverviewView } from './pms-dashboard-overview'
import { PmsDashboardReportView } from './pms-dashboard-report'
import { pmsProjectLabel } from './pms-queue-row-parts'
import { PMS_ALL_EMPLOYEES, storedChoice, usePmsStore } from './pms-store'
import type { PmsItem } from '../../../../shared/codezera/pms-types'
import {
  PMS_QUEUE_ROLES,
  type PmsDashboardFilters,
  type PmsDashboardScope,
  type PmsQueueRole
} from '../../../../shared/codezera/pms-dashboard-types'

const SECTION_KEY = 'codezera.pms.dashboardSection'
const ROLES_KEY = 'codezera.pms.queueRoles'
const SECTIONS = ['overview', 'detail', 'report'] as const
type Section = (typeof SECTIONS)[number]

function roleLabel(role: PmsQueueRole | 'all', mine: boolean): string {
  switch (role) {
    case 'processing':
      return mine
        ? translate('codezera.pms.role.processing', 'I handle')
        : translate('codezera.pms.role.processingOf', 'Handles')
    case 'verification':
      return mine
        ? translate('codezera.pms.role.verification', 'I verify')
        : translate('codezera.pms.role.verificationOf', 'Verifies')
    case 'analysis':
      return mine
        ? translate('codezera.pms.role.analysis', 'I analyze')
        : translate('codezera.pms.role.analysisOf', 'Analyzes')
    case 'reception':
      return mine
        ? translate('codezera.pms.role.reception', 'I receive')
        : translate('codezera.pms.role.receptionOf', 'Receives')
    default:
      return mine
        ? translate('codezera.pms.role.all', 'All my roles')
        : translate('codezera.pms.role.allOf', 'All roles')
  }
}

function storedRoles(): PmsQueueRole[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(ROLES_KEY) ?? '["processing"]')
    return PMS_QUEUE_ROLES.filter((role) => Array.isArray(saved) && saved.includes(role))
  } catch {
    return ['processing']
  }
}

/** Keeps the previous array when PMS kept the same values, so the filters do not change and refetch. */
function sameOr(previous: string[], next: string[]): string[] {
  return previous.length === next.length && previous.every((value, i) => value === next[i])
    ? previous
    : next
}

/** "Việc của tôi": the PMS Ticket Dashboard — overview, ranked queue and report under one set of filters. */
export function PmsDashboardView({
  onOpen,
  reloadKey
}: {
  onOpen: (item: PmsItem) => void
  reloadKey: number
}): React.JSX.Element {
  const viewAs = usePmsStore((s) => s.viewAs)
  const setViewAs = usePmsStore((s) => s.setViewAs)
  const [section, setSection] = useState<Section>(() =>
    storedChoice(SECTION_KEY, SECTIONS, 'detail')
  )
  const [roles, setRoles] = useState<PmsQueueRole[]>(storedRoles)
  const [companies, setCompanies] = useState<string[]>([])
  const [projectTypes, setProjectTypes] = useState<string[]>([])
  const [projects, setProjects] = useState<string[]>([])
  const [departments, setDepartments] = useState<string[]>([])
  const [scope, setScope] = useState<PmsDashboardScope | null>(null)

  const filters = useMemo<PmsDashboardFilters>(
    () => ({
      roles,
      companies,
      projectTypes,
      projects,
      departments,
      ...(viewAs === '' ? {} : { user: viewAs === PMS_ALL_EMPLOYEES ? '' : viewAs })
    }),
    [roles, companies, projectTypes, projects, departments, viewAs]
  )

  const onScope = useCallback((next: PmsDashboardScope) => {
    setScope(next)
    // PMS drops picked values without tickets left; follow it so the pickers show what applies.
    setCompanies((prev) => sameOr(prev, next.kept.companies))
    setProjectTypes((prev) => sameOr(prev, next.kept.projectTypes))
    setProjects((prev) => sameOr(prev, next.kept.projects))
    setDepartments((prev) => sameOr(prev, next.kept.departments))
  }, [])

  const showSection = (next: Section): void => {
    localStorage.setItem(SECTION_KEY, next)
    setSection(next)
  }

  const pickRoles = (next: PmsQueueRole[]): void => {
    localStorage.setItem(ROLES_KEY, JSON.stringify(next))
    setRoles(next)
  }

  const sectionProps = { filters, onScope, onOpen, reloadKey }
  const mine = viewAs === ''

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-2 border-b border-border/50 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            value={section}
            onValueChange={(value) => {
              const next = SECTIONS.find((entry) => entry === value)
              if (next) {
                showSection(next)
              }
            }}
            aria-label={translate('codezera.pms.dashboard.sections', 'Dashboard view')}
            variant="outline"
            size="sm"
          >
            <ToggleGroupItem value="overview">
              {translate('codezera.pms.dashboard.overview', 'Overview')}
            </ToggleGroupItem>
            <ToggleGroupItem value="detail">
              {translate('codezera.pms.dashboard.detail', 'Detail')}
            </ToggleGroupItem>
            <ToggleGroupItem value="report">
              {translate('codezera.pms.dashboard.report', 'Report')}
            </ToggleGroupItem>
          </ToggleGroup>
          <PmsMultiPicker
            values={companies}
            onChange={setCompanies}
            options={(scope?.companies ?? []).map((name) => ({ value: name, label: name }))}
            allLabel={translate('codezera.pms.dashboard.allCompanies', 'All companies')}
            ariaLabel={translate('codezera.pms.dashboard.company', 'Company')}
            className="w-48 text-xs"
          />
          <PmsMultiPicker
            values={projects}
            onChange={setProjects}
            options={(scope?.projects ?? []).map((name) => ({
              value: name,
              label: pmsProjectLabel(name)
            }))}
            allLabel={translate('codezera.pms.dashboard.allProjects', 'All projects')}
            ariaLabel={translate('codezera.pms.dashboard.project', 'Project')}
            className="w-56 text-xs"
          />
          {scope && scope.departments.length > 0 ? (
            <PmsMultiPicker
              values={departments}
              onChange={setDepartments}
              options={scope.departments.map((name) => ({ value: name, label: name }))}
              allLabel={translate('codezera.pms.dashboard.allDepartments', 'All departments')}
              ariaLabel={translate('codezera.pms.dashboard.department', 'Department')}
              className="w-44 text-xs"
            />
          ) : null}
          {scope && scope.projectTypes.length > 1 ? (
            <div
              className="flex"
              role="group"
              aria-label={translate('codezera.pms.dashboard.projectType', 'Project type')}
            >
              <ToggleGroup
                type="single"
                value={projectTypes.length === 0 ? 'all' : ''}
                onValueChange={(value) => value === 'all' && setProjectTypes([])}
                variant="outline"
                size="sm"
                className="rounded-r-none"
              >
                <ToggleGroupItem value="all">
                  {translate('codezera.pms.dashboard.allTypes', 'All')}
                </ToggleGroupItem>
              </ToggleGroup>
              <ToggleGroup
                type="multiple"
                value={projectTypes}
                onValueChange={setProjectTypes}
                variant="outline"
                size="sm"
                className="-ml-px rounded-l-none"
              >
                {scope.projectTypes.map((type) => (
                  <ToggleGroupItem key={type.value} value={type.value}>
                    {type.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group">
          {(['all', ...PMS_QUEUE_ROLES] as const).map((entry) => {
            const pressed = entry === 'all' ? roles.length === 0 : roles.includes(entry)
            return (
              <button
                key={entry}
                type="button"
                aria-pressed={pressed}
                onClick={() =>
                  pickRoles(
                    entry === 'all'
                      ? []
                      : PMS_QUEUE_ROLES.filter((role) =>
                          role === entry ? !pressed : roles.includes(role)
                        )
                  )
                }
                className={cn(
                  'rounded-md border px-2 py-1 text-xs transition',
                  pressed
                    ? 'border-border/50 bg-foreground/90 text-background'
                    : 'border-border/50 bg-transparent text-foreground hover:bg-muted/50'
                )}
              >
                {roleLabel(entry, mine)}
              </button>
            )
          })}
        </div>
      </div>
      {section === 'overview' ? (
        <PmsDashboardOverviewView
          {...sectionProps}
          onPickProject={(name) => {
            setProjects([name])
            showSection('detail')
          }}
          onPickUser={(id) => {
            setViewAs(id)
            showSection('detail')
          }}
        />
      ) : section === 'report' ? (
        <PmsDashboardReportView {...sectionProps} />
      ) : (
        <PmsQueueView {...sectionProps} />
      )}
    </div>
  )
}
