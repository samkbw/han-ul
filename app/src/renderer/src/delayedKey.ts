// 짧은 대기에는 표시를 띄우지 않는다(깜빡임 방지): 같은 key가 ms 넘게 이어질 때만 보인다.
import { useEffect, useState } from 'react'

/** key가 ms 넘게 바뀌지 않으면 show(key). 돌려준 함수로 취소한다(key가 바뀌거나 끝났을 때) */
export function showAfter(key: string | null, ms: number, show: (key: string) => void): () => void {
  if (key === null) return () => undefined
  const timer = setTimeout(() => show(key), ms)
  return () => clearTimeout(timer)
}

/** key가 ms 넘게 이어진 동안만 true */
export function useDelayedKey(key: string | null, ms: number): boolean {
  const [shown, setShown] = useState<string | null>(null)
  useEffect(() => showAfter(key, ms, setShown), [key, ms])
  return key !== null && shown === key
}
