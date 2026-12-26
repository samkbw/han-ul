// 따로 창으로 열린 메신저 방 번호들(본체가 방 창을 열고 닫을 때 알려 준다)
import { useEffect, useState } from 'react'
import { api } from '../api'

export function useRoomWindows(): string[] {
  const [ids, setIds] = useState<string[]>([])
  useEffect(() => {
    let alive = true
    void api.invoke('window.roomWindows').then(list => { if (alive) setIds(list) }).catch(e => console.error('[메신저] 방 창 목록 읽기 오류', e))
    const off = api.onRoomWindows(list => { console.info(`[메신저] 방 창 ${list.length}개`); setIds(list) })
    return () => { alive = false; off() }
  }, [])
  return ids
}
