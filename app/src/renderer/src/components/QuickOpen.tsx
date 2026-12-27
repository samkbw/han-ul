// 이름으로 파일 열기
import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import type { IpcChannels } from '@shared/ipc-types'
import { api, errText } from '../api'
import { QuickPick } from './QuickPick'

export function QuickOpen({ projectId, onOpen, onClose }: { projectId: string; onOpen: (rel: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ query: string; files: ReturnType<IpcChannels['fs.mentions']>; error?: string }>()
  const needle = query.trim()
  useEffect(() => {
    if (!needle) { setResult(undefined); return }
    let active = true
    const timer = setTimeout(() => {
      void api.invoke('fs.mentions', projectId, needle)
        .then(entries => { if (active) setResult({ query: needle, files: entries.filter(entry => entry.type === 'file') }) })
        .catch(error => { if (active) setResult({ query: needle, files: [], error: errText(error) }) })
    }, 120)
    return () => { active = false; clearTimeout(timer) }
  }, [projectId, needle])
  const current = result?.query === needle ? result : undefined
  return <QuickPick label={t('main:findFile')} placeholder={t('workspace:filePlaceholder')} query={query} onQuery={setQuery}
    items={(current?.files ?? []).map(file => ({ key: file.path, title: file.name, detail: file.path }))}
    status={needle && (current?.error ?? (current ? t('workspace:noMatchingFiles') : t('workspace:searching')))}
    onChoose={onOpen} onClose={onClose} />
}
