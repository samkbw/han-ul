// 최근 프로젝트를 이름으로 찾아 열기
import { useState } from 'react'
import type { Project } from '@shared/ipc-types'
import { QuickPick } from './QuickPick'

export function RecentProjects({ recent, onOpen, onClose }: { recent: Project[] | null; onOpen: (p: Project) => void; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const found = (recent ?? []).filter(p => `${p.name} ${p.path}`.toLowerCase().includes(needle))
  return <QuickPick label="최근 프로젝트" placeholder="열 프로젝트의 이름" query={query} onQuery={setQuery}
    items={found.map(p => ({ key: p.id, title: p.missing ? `${p.name} (없음)` : p.name, detail: p.path }))}
    status={recent === null ? '읽는 중…' : recent.length ? '일치하는 프로젝트가 없습니다.' : '아직 연 프로젝트가 없습니다.'}
    onChoose={id => { const project = recent?.find(p => p.id === id); if (project) onOpen(project) }} onClose={onClose} />
}
