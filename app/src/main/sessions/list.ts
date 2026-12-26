// 세션 목록 규칙(공식 목록만 쓴다). 순수 함수라 시험에서 가짜 SDK·app-server 결과로 확인한다.

/** 한울 리드 세션 표시(공식 tagSession). 워커 세션에는 붙이지 않는다 */
export const HANUL_TAG = 'hanul'

export interface ClaudeListed { sessionId: string; tag?: string; archived?: boolean }

/**
 * Claude 대화 목록 = 터미널 /resume과 같은 목록(includeProgrammatic:false)
 * ∪ 한울 리드 세션(includeProgrammatic:true 중 tag==='hanul': 한울 채팅은 -p라 sdk-cli로 저장되어 앞 목록에 없다).
 * 같은 세션은 하나만(앞 목록 것을 쓴다), 보관 목록이 필요한 경우 공식 archived 값도 보존한다.
 */
export function mergeClaudeLists<T extends ClaudeListed>(visible: T[], programmatic: T[], includeArchived = false): T[] {
  const out = new Map<string, T>()
  for (const s of visible) if (s?.sessionId && !out.has(s.sessionId)) out.set(s.sessionId, s)
  for (const s of programmatic) if (s?.sessionId && s.tag === HANUL_TAG && !out.has(s.sessionId)) out.set(s.sessionId, s)
  return [...out.values()].filter(s => includeArchived || s.archived !== true)
}

/** Codex 공식 목록의 source(문자열 또는 하위 에이전트 객체). 워커(exec)는 뺀다 */
export function codexSourceKind(source: unknown): string | undefined {
  if (typeof source === 'string') return source
  if (source && typeof source === 'object') return JSON.stringify(source)
  return undefined
}
export function isCodexLeadThread(thread: { source?: unknown }): boolean {
  return codexSourceKind(thread.source) !== 'exec'
}
