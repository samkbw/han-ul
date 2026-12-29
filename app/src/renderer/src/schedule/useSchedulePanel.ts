import { useEffect, useState } from 'react'
import type { SchedulePanelView } from '@shared/schedule'
import { localDay } from '@shared/scheduleDate'
import { api, errText } from '../api'

export function useSchedulePanel(date = localDay(Date.now()), month = date.slice(0, 7) + '-01', older = false) {
  const [data, setData] = useState<SchedulePanelView>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true, revision = 0
    function refresh() {
      const request = ++revision
      void api.invoke('schedule.panel', date, month, older).then(value => {
        if (current && request === revision) { setData(value); setError('') }
      }).catch(reason => { if (current && request === revision) setError(errText(reason)) })
    }
    const off = api.onScheduleChanged(refresh)
    refresh()
    return () => { current = false; off() }
  }, [date, month, older])
  return { data, error }
}
