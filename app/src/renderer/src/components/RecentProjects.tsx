// 최근 프로젝트를 이름으로 찾아 열기
import { t } from '../../../shared/i18n'
import { useState } from 'react'
import type { Project } from '@shared/ipc-types'
import { QuickPick } from './QuickPick'

export function RecentProjects({ recent, onOpen, onClose }: { recent: Project[] | null; onOpen: (p: Project) => void; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const found = (recent ?? []).filter(p => `${p.name} ${p.path}`.toLowerCase().includes(needle))
  return <QuickPick label={t('main:recentProjects')} placeholder={t('workspace:projectPlaceholder')} query={query} onQuery={setQuery}
    items={found.map(p => ({ key: p.id, title: p.missing ? t('menu:missingProject', { name: p.name }) : p.name, detail: p.path }))}
    status={recent === null ? t('workspace:loading') : recent.length ? t('workspace:noMatchingProjects') : t('menu:noRecent')}
    onChoose={id => { const project = recent?.find(p => p.id === id); if (project) onOpen(project) }} onClose={onClose} />
}
