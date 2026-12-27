import { t } from '../../../shared/i18n'
import { useState } from 'react'
import type { ProjectTask } from '@shared/ipc-types'
import { QuickPick } from './QuickPick'

export type TaskMode = 'build' | 'rebuild' | 'test' | 'run' | 'configure'
export interface TaskSelection { projectId: string; mode: TaskMode; tasks: ProjectTask[] }

const LABEL: Record<TaskMode, string> = {
  get build() { return t('workspace:chooseBuild') }, get rebuild() { return t('workspace:chooseRebuild') }, get test() { return t('workspace:runTest') },
  get run() { return t('workspace:runProjectTask') }, get configure() { return t('workspace:configureBuild') }
}

export function ProjectTaskPicker({ selection, onChoose, onClose }: {
  selection: TaskSelection; onChoose: (task: ProjectTask) => void; onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const items = selection.tasks.flatMap(task => `${task.script} ${task.manifest}`.toLowerCase().includes(needle)
    ? [{ key: JSON.stringify(task), title: task.script, detail: task.manifest }] : [])
  return <QuickPick label={LABEL[selection.mode]} placeholder={t('workspace:taskPlaceholder')} query={query} onQuery={setQuery} items={items}
    status={selection.tasks.length ? t('workspace:noMatchingTasks')
      : selection.mode === 'rebuild' ? t('workspace:noRebuildTasks')
      : selection.mode === 'test' ? t('workspace:noTestTasks') : t('workspace:noNpmTasks')}
    onChoose={key => { const task = selection.tasks.find(item => JSON.stringify(item) === key); if (task) onChoose(task) }} onClose={onClose} />
}
