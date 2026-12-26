import { useCallback, useState } from 'react'
import { useShortcut } from './shortcuts'

const key = 'hanul.sidebarCollapsed'

export function useSidebar(advanced: boolean) {
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(key) !== 'true' }
    catch (error) { console.error('[왼쪽 칸] 상태 읽기 실패', error); return true }
  })
  const toggle = useCallback(() => {
    const next = !open
    setOpen(next)
    try {
      localStorage.setItem(key, String(!next))
      console.info(`[왼쪽 칸] ${next ? '펼치기' : '접기'} 저장 완료`)
    } catch (error) { console.error('[왼쪽 칸] 상태 저장 실패', error) }
  }, [open])
  useShortcut('sidebar', toggle, advanced)
  return { open, toggle }
}
