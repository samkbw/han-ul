// 압축 전 대화 잇기(2026-12-08 결정 A): 공식 getSessionMessages는 마지막 압축 지점 뒤만 준다.
// 공식 기록 내보내기(importSessionToStore)의 압축 지점(compact_boundary)에 적힌 logicalParentUuid에서 parentUuid를 거슬러 올라가
// 그 앞 대화를 붙인다. 압축이 여러 번이면 지점마다 같은 방법으로 계속 올라간다. 뒤쪽에 이미 있는 메시지는 다시 넣지 않는다.
const SHOWN = new Set(['user', 'assistant', 'system'])

const isBoundary = (r: any): boolean => r?.type === 'system' && r.subtype === 'compact_boundary'

// getSessionMessages는 압축 지점에서 subtype을 빼고 주고, 압축 뒤에도 남겨 둔 메시지를 지점 뒤에 준다.
// 내보낸 기록의 지점으로 바꾸고, 실제로 압축한 자리(logicalParentUuid 바로 뒤)에 둔다.
function withBoundaryRecord(messages: any[], byId: Map<string, any>): any[] {
  const out = messages.map(m => m?.type === 'system' && isBoundary(byId.get(m.uuid)) ? byId.get(m.uuid) : m)
  for (const boundary of out.filter(isBoundary)) {
    const from = out.indexOf(boundary)
    const parent = out.findIndex(m => m?.uuid === boundary.logicalParentUuid)
    if (parent <= from) continue
    out.splice(from, 1)
    out.splice(parent, 0, boundary)
  }
  return out
}

export function withCompactHistory(messages: any[], records: any[]): any[] {
  const byId = new Map<string, any>()
  for (const r of records) if (r && typeof r.uuid === 'string' && !r.isSidechain) byId.set(r.uuid, r)
  const firstUuid = messages[0]?.uuid
  messages = withBoundaryRecord(messages, byId)
  const have = new Set(messages.map(m => m?.uuid))
  // 첫 메시지는 압축 지점일 수도, 남겨 둔 메시지일 수도 있다. 이미 있는 메시지는 건너뛰며 올라간다
  let next: unknown = firstUuid
  const earlier: any[] = []
  const seen = new Set<string>()
  while (typeof next === 'string' && !seen.has(next)) {
    seen.add(next)
    const r = byId.get(next)
    if (!r) break
    // 지점마다 남는 압축 요약(isCompactSummary)은 mapClaudeMessages가 걸러 낸다
    if (SHOWN.has(r.type) && !have.has(r.uuid)) earlier.push(r)
    next = isBoundary(r) ? r.logicalParentUuid : r.parentUuid
  }
  return earlier.length ? [...earlier.reverse(), ...messages] : messages
}
