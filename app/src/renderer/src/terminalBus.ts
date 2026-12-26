// 터미널 출력 모음: 화면이 붙기 전에 온 출력도 잃지 않게 터미널마다 최근 출력을 모아 두고, 다시 붙으면 다시 보여 준다
// (위치를 옮기거나 CLI·채팅을 오가 화면이 새로 그려져도 내용이 남는다).
import type { TerminalEvent } from '@shared/ipc-types'
import { api } from './api'

const HISTORY_MAX = 400_000
type Listener = (e: TerminalEvent) => void
const history = new Map<string, string>()
const exited = new Map<string, TerminalEvent>()
const listeners = new Map<string, Set<Listener>>()
let started = false

function start(): void {
  if (started) return
  started = true
  api.onTerminal(e => {
    if (e.data) {
      const next = (history.get(e.terminalId) ?? '') + e.data
      history.set(e.terminalId, next.length > HISTORY_MAX ? next.slice(-HISTORY_MAX) : next)
    }
    if (e.exit !== undefined) exited.set(e.terminalId, e)
    listeners.get(e.terminalId)?.forEach(l => l(e))
  })
}

/** 터미널을 열기 전에 부른다(첫 출력부터 모은다) */
export function watchTerminals(): void { start() }

/** 지금까지의 출력을 replay로 넘기고, 이후 출력을 받는다 */
export function attachTerminal(id: string, replay: (data: string) => void, listen: Listener): () => void {
  start()
  const saved = history.get(id)
  if (saved) replay(saved)
  const completion = exited.get(id)
  if (completion) listen(completion)
  const set = listeners.get(id) ?? new Set<Listener>()
  set.add(listen); listeners.set(id, set)
  return () => { set.delete(listen) }
}

export function forgetTerminal(id: string): void { history.delete(id); exited.delete(id); listeners.delete(id) }
