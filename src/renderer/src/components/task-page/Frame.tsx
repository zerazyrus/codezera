import type { TaskPageGroups } from './task-page-groups'
import { TaskPageListChrome } from './ListChrome'
import { TaskPageContent } from './Content'
import { useCodezeraTaskPage } from '@/codezera/pms/PmsTaskPage'
import { RailPage, RailPageBody } from '@/components/rail-page/RailPage'
export function TaskPageFrame({ groups }: { groups: TaskPageGroups }): React.JSX.Element | null {
  const codezeraTaskPage = useCodezeraTaskPage(groups)
  if (codezeraTaskPage) {
    return codezeraTaskPage
  }
  return (
    <RailPage>
      <TaskPageListChrome groups={groups} />
      <RailPageBody>
        <TaskPageContent groups={groups} />
      </RailPageBody>
    </RailPage>
  )
}
