import { createContext, useContext } from 'react'
import { workLabel, type Work } from './work'
import type { MessengerAlert } from '@shared/messenger'
import { t } from '../../../shared/i18n'
import { api } from '../api'

export const StartWork = createContext<(id: string, date: string, alert?: MessengerAlert) => Promise<void>>(
  (id, date) => api.invoke('window.startSchedule', id, date)
)

export function WorkActions({ item, alert, disabled, run, complete, change, part = 'all', past = false }: {
  item: Work; alert?: MessengerAlert; disabled: boolean; run: (work: () => Promise<void>) => void
  complete: () => void; change: () => void; part?: 'main' | 'more' | 'all'; past?: boolean
}) {
  const start = useContext(StartWork)
  const open = <button type="button" className="small" disabled={disabled}
    onClick={() => run(() => start(item.id, item.date, alert))}>{workLabel(item)}</button>
  const done = <button type="button" className="small" disabled={disabled} onClick={complete}>{t('common:done')}</button>
  const date = !item.working && <button type="button" className="small" disabled={disabled}
    onClick={change}>{item.date ? t('schedule:changeDate') : t('schedule:setWorkDate')}</button>
  const doneFirst = past && !item.waiting && !item.working
  return <>
    {part !== 'more' && (doneFirst ? done : open)}
    {part !== 'main' && (doneFirst ? <>{open}{date}</> : item.date ? <>{done}{date}</> : <>{date}{done}</>)}
  </>
}
