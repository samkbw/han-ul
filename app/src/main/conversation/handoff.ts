// 리드 바꾸기에 쓰는 문구. 요약 단계는 없다(PLAN 2장): 새 리드에게는 넘겨받았다는 사실과 직전 대화 위치만 알린다.
import type { Provider } from '../adapters/types'
export const HANDOFF_TIMEOUT_MS = 180000

export const providerName = (provider: Provider): string => provider === 'claude' ? 'Claude' : 'Codex'

/** 직전 리드: 공식 세션 위치(Codex thread/list의 path, Claude는 설정 폴더+프로젝트 폴더). accountRemoved면 기록을 읽을 곳이 없다 */
export interface PreviousLead {
  provider: Provider
  sessions: { provider: Provider; sessionId: string; home: string; cwd: string; path?: string }[]
  accountRemoved: boolean
}

const where = (s: PreviousLead['sessions'][number]): string => s.provider === 'codex'
  ? `Codex thread ${s.sessionId}${s.path ? ` (rollout file: ${s.path})` : ''}, CODEX_HOME ${s.home}`
  : `Claude Code session ${s.sessionId} (CLAUDE_CONFIG_DIR ${s.home}, project folder ${s.cwd})`

/** 새 리드 지시문(예전 기록은 첫 입력)의 머리 JSON에 넣는 직전 세션(기계가 읽는 형식). 대화 연결은 이것으로만 읽는다(DB에 저장하지 않음) */
export interface HandoffSession { provider: Provider; sessionId: string; home: string; cwd: string; path?: string }
export interface HandoffHead { from: Provider | null; to: Provider; previous: HandoffSession[] }

/** 새 리드의 공식 지시문 채널로 보내는 메모. 화면에는 리드가 바뀌었다는 구분선만 보인다(transcript classifyInput) */
export function handoffMessage(previous: PreviousLead | null, to: Provider): string {
  const head: HandoffHead = { from: previous?.provider ?? null, to, previous: previous && !previous.accountRemoved ? previous.sessions.map(s => ({ ...s })) : [] }
  const source = !previous ? 'There is no previous lead conversation.'
    : previous.accountRemoved ? `The previous lead was ${providerName(previous.provider)}; its account was removed, so its conversation cannot be read.`
      : `The previous lead was ${providerName(previous.provider)}. Its conversation is in its official session history: ${previous.sessions.map(where).join('; ')}.`
  const note = `You are now the LEAD of this Han-ul conversation. ${source} `
    + 'The previous conversation is not included here. Read it only when you need it to answer, starting from the most recent part. '
    + 'Do not announce the handoff. Wait for the next user message.'
  return `[HANUL:handoff]${JSON.stringify(head)}\n[HANUL:note]${note}[/HANUL:note]`
}

const isProvider = (v: unknown): v is Provider => v === 'claude' || v === 'codex'
/**
 * 리드 바꾸기 지시문 또는 예전 첫 입력에서 직전 세션을 읽는다. 새 형식은 머리 JSON의 previous,
 * 예전 형식(previous 없음)은 안내 문장(where)에서 읽는다(옮기기용 대비, 2026-11-27 이전 기록).
 * 리드 바꾸기 입력이 아니면 null.
 */
export function parseHandoff(text: string): HandoffHead | null {
  if (typeof text !== 'string' || !text.startsWith('[HANUL:handoff]')) return null
  const newline = text.indexOf('\n')
  const rawHead = newline < 0 ? text.slice('[HANUL:handoff]'.length) : text.slice('[HANUL:handoff]'.length, newline)
  let meta: any = null
  try { meta = JSON.parse(rawHead) } catch { /* 아주 예전 형식: 머리 없음 */ }
  const from = isProvider(meta?.from) ? meta.from : null
  const to = isProvider(meta?.to) ? meta.to : (from === 'claude' ? 'codex' : 'claude')
  if (Array.isArray(meta?.previous)) {
    const previous = meta.previous.filter((s: any) => isProvider(s?.provider) && typeof s.sessionId === 'string' && s.sessionId && typeof s.home === 'string' && typeof s.cwd === 'string')
      .map((s: any): HandoffSession => ({ provider: s.provider, sessionId: s.sessionId, home: s.home, cwd: s.cwd, ...(typeof s.path === 'string' && s.path ? { path: s.path } : {}) }))
    return { from, to, previous }
  }
  const note = /\[HANUL:note\]([\s\S]*?)\[\/HANUL:note\]/.exec(text)?.[1] ?? ''
  const previous: HandoffSession[] = []
  for (const m of note.matchAll(/Codex thread (\S+?)(?: \(rollout file: ([^)]*)\))?, CODEX_HOME (.+?)(?=; (?:Codex thread|Claude Code session) |\. The previous conversation|\.\s*$|$)/g))
    previous.push({ provider: 'codex', sessionId: m[1], home: m[3].trim(), cwd: '', ...(m[2] ? { path: m[2] } : {}) })
  for (const m of note.matchAll(/Claude Code session (\S+) \(CLAUDE_CONFIG_DIR (.+?), project folder (.+?)\)(?=; |\.)/g))
    previous.push({ provider: 'claude', sessionId: m[1], home: m[2], cwd: m[3] })
  return { from, to, previous }
}

/** 계정 모델 목록 정리: 'default'를 맨 앞에 두고 빈 값·중복을 뺀다. */
export function normalizeModels(list: unknown[]): string[] {
  return ['default', ...new Set(list.map(m => String(m ?? '').trim()).filter(m => m && m !== 'default'))]
}

export function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => void, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([work, new Promise<never>((_, reject) => {
    timer = setTimeout(() => { onTimeout(); reject(new Error(message)) }, ms)
  })]).finally(() => clearTimeout(timer))
}
