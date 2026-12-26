import { useEffect, useState } from 'react'
import { api } from '../api'

const empty: Record<string, string> = {}

export function useScheduleHolidays(year: number, enabled = true): Record<string, string> {
  const [result, setResult] = useState<{ year: number; names: Record<string, string> }>()
  useEffect(() => {
    if (!enabled) return
    let current = true
    void api.invoke('schedule.holidays', year).then(names => {
      if (current) setResult({ year, names })
    }).catch(error => console.error('[일정] 공휴일 불러오기 실패', error))
    return () => { current = false }
  }, [year, enabled])
  return result?.year === year ? result.names : empty
}
