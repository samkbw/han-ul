import { useEffect, useState } from 'react'
import type { UpdateState } from '@shared/update'
import { api, errText } from '../api'

export function useUpdateState(popupHost = false): UpdateState | undefined {
  const [state, setState] = useState<UpdateState>()
  useEffect(() => {
    let alive = true
    let receivedEvent = false
    const off = api.onUpdateState(next => {
      receivedEvent = true
      setState(next)
    })
    void api.updateState(popupHost ? true : undefined).then(next => {
      if (alive && !receivedEvent) setState(next)
    }).catch(error => {
      console.error('[업데이트] 상태 읽기 오류', error)
      if (alive && !receivedEvent) setState({ currentVersion: '', status: 'error', message: errText(error) })
    })
    return () => {
      alive = false
      off()
      if (popupHost) void api.updateState(false).catch(error => console.error('[업데이트] 창 등록 해제 오류', error))
    }
  }, [popupHost])
  return state
}
