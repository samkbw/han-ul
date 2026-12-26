import { useState } from 'react'
import type { ProjectTask } from '@shared/ipc-types'
import { QuickPick } from './QuickPick'

export type TaskMode = 'build' | 'rebuild' | 'test' | 'run' | 'configure'
export interface TaskSelection { projectId: string; mode: TaskMode; tasks: ProjectTask[] }

const LABEL: Record<TaskMode, string> = {
  build: '기본 빌드 작업 선택', rebuild: '다시 빌드 작업 선택', test: '테스트 작업 실행', run: '프로젝트 작업 실행', configure: '기본 빌드 작업 구성'
}

export function ProjectTaskPicker({ selection, onChoose, onClose }: {
  selection: TaskSelection; onChoose: (task: ProjectTask) => void; onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const items = selection.tasks.flatMap(task => `${task.script} ${task.manifest}`.toLowerCase().includes(needle)
    ? [{ key: JSON.stringify(task), title: task.script, detail: task.manifest }] : [])
  return <QuickPick label={LABEL[selection.mode]} placeholder="작업 이름 또는 경로" query={query} onQuery={setQuery} items={items}
    status={selection.tasks.length ? '일치하는 작업이 없습니다.'
      : selection.mode === 'rebuild' ? '등록된 다시 빌드 작업이 없습니다.'
      : selection.mode === 'test' ? '실행할 테스트 작업이 없습니다.' : '프로젝트에 등록된 npm 작업이 없습니다.'}
    onChoose={key => { const task = selection.tasks.find(item => JSON.stringify(item) === key); if (task) onChoose(task) }} onClose={onClose} />
}
