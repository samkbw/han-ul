import { useEffect, useState } from 'react'
import type { ProviderStatus } from '@shared/ipc-types'
import { api } from './api'

export function useProviderStatuses() {
  const [statuses, setStatuses] = useState<ProviderStatus[]>([])
  useEffect(() => {
    let alive = true
    const off = api.onChatEvent(({ event }) => {
      if (event.t === 'statusChanged') setStatuses(current => [...current.filter(s => s.provider !== event.status.provider), event.status])
    })
    void api.invoke('ai.status').then(s => { if (alive) setStatuses(current => [...s.filter(status => !current.some(c => c.provider === status.provider)), ...current]) }).catch(console.error)
    return () => { alive = false; off() }
  }, [])
  return statuses
}
