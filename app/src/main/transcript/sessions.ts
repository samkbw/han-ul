// 대화 내용은 공식 기록에서만 읽는다(DB에 리드 세션 번호·대화 사본을 두지 않는다).
// 리드 연결은 보존한 실행 지시문(예전 기록은 첫 입력)이 가리키는 직전 공식 세션을 따라 읽는다.
import path from 'node:path'
import { stat } from 'node:fs/promises'
import { echoMessages } from './index'
import type { DB } from '../store/db'
import type { Message } from '../../shared/ipc-types'
import type { Account, Provider } from '../adapters/types'
import { OfficialSessions, type SessionService } from '../sessions'
import type { SessionInfo } from '../sessions'
import { log, logOp } from '../log'

/** 열려 있는 대화가 가리키는 공식 리드 세션. sessionId가 없으면 아직 AI가 번호를 주지 않은 새 대화 */
export interface LeadRef { id: string; projectId: string; cwd: string; account: Account; sessionId: string | null }
export interface HandoffLocation { provider: Provider; sessionId: string; home: string; cwd: string; path?: string }
export interface PreviousLookup { accountId: string; sessionId: string; info: SessionInfo | null }

const services = new WeakMap<DB, SessionService>()
const caches = new WeakMap<DB, Map<string, { stamp: string; messages: Message[] }>>()
export function setSessionService(db: DB, service: SessionService): void { services.set(db, service) }
/** 앱 전체가 같이 쓰는 공식 세션 서비스(목록을 기억한다) */
export function sessionService(db: DB): SessionService {
  let found = services.get(db)
  if (!found) { found = new OfficialSessions(); services.set(db, found) }
  return found
}
function cache(db: DB): Map<string, { stamp: string; messages: Message[] }> {
  let found = caches.get(db)
  if (!found) { found = new Map(); caches.set(db, found) }
  return found
}
async function sessionStamp(db: DB, account: Account, sessionId: string, cwd: string): Promise<string> {
  try {
    const found = await findSession(db, account, cwd, sessionId, false)
    return found ? `${found.lastModified}:${found.fileSize ?? ''}` : ''
  } catch (error) { log.warn('transcript', `session ${sessionId} meta before read failed: ${String(error)}`); return '' }
}
const cacheKey = (account: Account, sessionId: string) => `${account.provider}:${path.resolve(account.home).toLowerCase()}:${sessionId}`

/** 직전 리드 세션의 계정: 같은 설정 폴더의 계정이 있으면 그것, 없으면(계정을 지움) 설정 폴더만으로 읽는다 */
export function accountForHome(db: DB, provider: Provider, home: string): Account {
  const rows = db.prepare('SELECT * FROM accounts WHERE provider=?').all(provider) as Account[]
  const found = rows.find(a => path.resolve(a.home).toLowerCase() === path.resolve(home).toLowerCase())
  return found ?? { id: '', provider, name: provider === 'claude' ? 'Claude' : 'Codex', home }
}

/** 같은 세션을 동시에 읽으면 같은 약속을 나눠 쓴다 */
type SessionRead = { messages: Message[] | null; failed: boolean }
const readingSessions = new WeakMap<DB, Map<string, Promise<SessionRead>>>()
const readingChains = new WeakMap<DB, Map<string, Promise<ChainResult>>>()
function inflight<T>(store: WeakMap<DB, Map<string, Promise<T>>>, db: DB, key: string, run: () => Promise<T>): Promise<T> {
  let map = store.get(db)
  if (!map) { map = new Map(); store.set(db, map) }
  const pending = map.get(key)
  if (pending) { log.debug('transcript', `${key} joined in-flight read`); return pending }
  const started = run().finally(() => map!.delete(key))
  map.set(key, started)
  return started
}
/** 공식 경로(Codex thread/list path)가 있으면 그 파일의 수정 시각·크기. 없거나 못 읽으면 '' */
async function fileStamp(file: string | undefined, provider: Provider): Promise<string> {
  if (!file) return ''
  try { const info = await stat(file); return `file:${info.mtimeMs}:${info.size}` }
  catch (error) {
    // 인계 기록의 경로는 고정이지만 Codex는 이후 원본을 압축할 수 있다 (rollout/src/compression.rs).
    if (provider === 'codex' && (error as NodeJS.ErrnoException).code === 'ENOENT' && file.endsWith('.jsonl')) {
      return fileStamp(file + '.zst', provider)
    }
    log.warn('transcript', `stat ${file} failed: ${String(error)}`)
    return ''
  }
}

/**
 * 세션 하나의 공식 기록. 기억한 것이 변경 값과 같으면 다시 읽지 않는다(force면 반드시 다시 읽음).
 * 변경 값: file(공식 경로)이 있으면 파일의 수정 시각·크기, 없으면 공식 단건 조회의 수정 시각·크기.
 * 읽지 못하면 기억한 것(없으면 null).
 */
export async function readSession(db: DB, account: Account, sessionId: string, cwd: string, force = false, file?: string, info?: SessionInfo | null): Promise<Message[] | null> {
  return (await readSessionResult(db, account, sessionId, cwd, force, file, info)).messages
}

function readSessionResult(db: DB, account: Account, sessionId: string, cwd: string, force = false, file?: string, info?: SessionInfo | null): Promise<SessionRead> {
  const key = cacheKey(account, sessionId)
  return inflight(readingSessions, db, `${key}:${force ? 'force' : ''}`, async () => {
    const known = cache(db).get(key)
    let stamp = force ? '' : await fileStamp(file, account.provider)
    // Codex force: 읽기 전에 그 세션의 공식 메타를 받아 둔다. 읽은 뒤 바뀌면 다음 목록 값과 달라 다시 읽고, 같으면 재사용한다
    if (force && account.provider === 'codex' && file) stamp = await fileStamp(file, account.provider)
    if ((!force || account.provider === 'codex') && !stamp) stamp = info === undefined
      ? await sessionStamp(db, account, sessionId, cwd)
      : info ? `${info.lastModified}:${info.fileSize ?? ''}` : ''
    if (!force && known && stamp && known.stamp === stamp) { log.debug('transcript', `session ${sessionId} reused (unchanged)`); return { messages: known.messages, failed: false } }
    const messages = await sessionService(db).readMessages(account, sessionId, cwd)
    if (!messages) {
      if (known) known.stamp = '' // 다음 읽기에서 같은 파일도 다시 확인한다
      return { messages: known?.messages ?? null, failed: true }
    }
    // force로 읽은 것은 다음 비교를 위해 파일 값을 붙여 둔다
    cache(db).set(key, { stamp: stamp || await fileStamp(file, account.provider), messages })
    return { messages, failed: false }
  })
}

/** 기록 첫 부분의 리드 바꾸기 구분선이 가리키는 직전 세션 */
export function handoffPrevious(messages: Message[]): HandoffLocation[] {
  const first = messages.find(m => m.kind === 'lead_change' || m.role === 'user')
  return first?.kind === 'lead_change' ? first.handoff ?? [] : []
}

/** 새 리드를 요청한 시각을 지시문에 함께 보존한다. 이전에 저장된 지시문에는 이 값이 없다. */
export function handoffInstructions(text: string, cutoff?: number): string {
  if (cutoff === undefined) return text
  const end = text.indexOf('\n')
  const prefix = '[HANUL:handoff]'
  const header = JSON.parse(text.slice(prefix.length, end))
  return prefix + JSON.stringify({ ...header, cutoff }) + text.slice(end).replace(
    '[/HANUL:note]', ` Use only messages through ${new Date(cutoff).toISOString()} from the previous session.[/HANUL:note]`)
}

function handoffCutoff(note?: { text: string }): number {
  const match = /^\[HANUL:handoff\](\{[^\r\n]*\})/.exec(note?.text ?? '')
  if (match) {
    try {
      const { cutoff } = JSON.parse(match[1])
      if (Number.isFinite(cutoff)) return cutoff
    } catch { /* 예전 지시문에는 JSON 머리가 없을 수 있다 */ }
  }
  return Infinity
}

export interface ChainResult { previous: Message[]; current: Message[]; unavailable: number; chain: number }
function withSeen(seen: Set<string>, tag: string, messages: Message[]): Message[] {
  return messages.map(message => {
    if (!seen.has(message.id)) { seen.add(message.id); return message }
    return { ...message, id: `${tag}:${message.id}` }
  })
}

/** 되돌아온 세션의 원래 구분선: 지시문 previous의 첫째는 되돌아오기 직전 세션, 나머지가 그 세션이 원래 넘겨받은 곳 */
function earlierDivider(divider: Message, ref: LeadRef, time: number): Message[] {
  const original = (divider.handoff ?? []).slice(1)
  if (!original.length) return []
  const text = `[HANUL:handoff]${JSON.stringify({ from: original[0].provider, to: ref.account.provider, previous: original })}`
  return echoMessages({ id: `${ref.sessionId}:handoff-earlier`, text }, ref.account.id, ref.account.provider, time)
}

/**
 * 대화 화면 기록: 직전 리드들(지시문 또는 예전 첫 입력의 연결을 따라 읽음, 오래된 것부터) + 지금 리드 세션.
 * forceSession: 턴이 끝난 뒤처럼 그 세션은 반드시 다시 읽는다. 직전 세션은 끝난 세션이라 기억한 것을 쓴다.
 */
export async function readChain(db: DB, ref: LeadRef, forceSession?: string, instructions?: (account: Account, sessionId: string) => { text: string; savedAt: number } | undefined, lookup?: PreviousLookup): Promise<ChainResult> {
  if (!ref.sessionId) return { previous: [], current: [], unavailable: 0, chain: 0 }
  return inflight(readingChains, db, `chain:${ref.id}:${cacheKey(ref.account, ref.sessionId)}:${forceSession ?? ''}`, () => logOp('transcript', `chain-read ${ref.sessionId}`, async () => {
    const started = Date.now()
    let unavailable = 0
    const read = async (account: Account, sessionId: string, cwd: string, note?: { text: string; savedAt: number }, force = false, file?: string) => {
      const info = lookup?.accountId === account.id && lookup.sessionId === sessionId ? lookup.info : undefined
      const { messages, failed } = await readSessionResult(db, account, sessionId, cwd, force, file, info)
      // 공식 목록에 아직 없는 새 세션은 전환 안내만 있거나 비어 있을 수 있다.
      if (failed) {
        const hasHistory = messages?.some(message => message.kind !== 'lead_change')
        const missing = !hasHistory && (info === undefined ? await officialSessionExists(db, account, cwd, sessionId) === false : !info)
        if (!missing) {
          unavailable++
          log.warn('transcript', `chain ${ref.id}: ${sessionId} unreadable, cached=${messages?.length ?? 0}`)
        }
      }
      if (!note || messages?.some(m => m.kind === 'lead_change')) return messages
      const divider = echoMessages({ id: `${sessionId}:handoff`, text: note.text }, account.id, account.provider, note.savedAt)
      return [...divider, ...(messages ?? [])]
    }
    const currentNote = instructions?.(ref.account, ref.sessionId!)
    const current = await read(ref.account, ref.sessionId!, ref.cwd, currentNote, forceSession === ref.sessionId)
    const currentKey = cacheKey(ref.account, ref.sessionId!)
    const visited = new Set([currentKey])
    const older: Message[][] = []
    // 되돌아온 리드: 직전 세션이 지금 세션을 다시 가리킨다. 그 직전 세션이 시작한 시각(returnStart)과 끝난 시각(returnEnd)
    let returnStart = Infinity, returnEnd = -Infinity
    const links = (messages: Message[], note: { text: string } | undefined, through: number) => {
      const cutoff = Math.min(through, handoffCutoff(note))
      return handoffPrevious(messages).map(location => ({ location, cutoff }))
    }
    let next = links(current ?? [], currentNote, Infinity)
    while (next.length) {
      const group: Message[] = []
      let following: typeof next = []
      for (const { location, cutoff } of next) {
        const id = cacheKey({ ...ref.account, provider: location.provider, home: location.home }, location.sessionId)
        if (visited.has(id)) { if (id !== currentKey) log.warn('transcript', `chain ${ref.id}: loop at ${id}, stopped`); continue }
        visited.add(id)
        const account = accountForHome(db, location.provider, location.home)
        const note = instructions?.(account, location.sessionId)
        const messages = await read(account, location.sessionId, location.cwd || ref.cwd, note, false, location.path)
        if (messages === null) continue
        const earlier = links(messages, note, cutoff)
        const divider = messages.find(message => message.kind === 'lead_change' || message.role === 'user')
        const visible = messages.filter(message => message.createdAt <= cutoff || (message === divider && message.kind === 'lead_change'))
        if (earlier.some(({ location: p }) => cacheKey({ ...ref.account, provider: p.provider, home: p.home }, p.sessionId) === currentKey) && visible.length) {
          returnStart = Math.min(returnStart, ...visible.map(m => m.createdAt))
          returnEnd = Math.max(returnEnd, ...visible.map(m => m.createdAt))
        }
        group.push(...visible.map(message => message.provider === 'claude' && message.activity?.taskId
          ? { ...message, sessionId: location.sessionId } : message))
        following = following.concat(earlier)
      }
      older.unshift(group)
      next = following
    }
    if (older.length) log.info('transcript', `chain ${ref.id}: ${older.length} previous lead sessions read ${Date.now() - started}ms`)
    const seen = new Set<string>()
    if (returnStart !== Infinity && current) {
      // 지금 세션의 예전 부분은 직전 세션보다 앞에, 되돌아온 뒤 부분은 뒤에 둔다(시각 순, 같은 시각이면 읽은 순서)
      const divider = current[0]?.kind === 'lead_change' && current[0].id.startsWith(`${ref.sessionId}:handoff`) ? current[0] : undefined
      const body = divider ? current.slice(1) : current
      const before = body.filter(m => m.createdAt < returnStart), after = body.filter(m => m.createdAt >= returnStart)
      const earlier = before.length && divider ? earlierDivider(divider, ref, before[0].createdAt) : []
      const merged = [...older.flat(), ...earlier, ...before].map((m, i) => ({ m, i })).sort((a, b) => a.m.createdAt - b.m.createdAt || a.i - b.i).map(x => x.m)
      log.info('transcript', `chain ${ref.id}: returned lead ${ref.sessionId}, ${before.length} earlier + ${after.length} later messages`)
      const previous = withSeen(seen, 'previous', merged)
      return { previous, current: withSeen(seen, 'current', [...(divider ? [{ ...divider, createdAt: returnEnd }] : []), ...after]), unavailable, chain: older.length }
    }
    const previous = older.flatMap((group, i) => withSeen(seen, `previous${i}`, group))
    return { previous, current: withSeen(seen, 'current', current ?? []), unavailable, chain: older.length }
  }))
}

/** 공식 단건 조회. 전체 목록은 단건 조회를 제공하지 않는 서비스에서만 사용한다. */
export async function findSession(db: DB, account: Account, cwd: string, sessionId: string, fresh = true): Promise<SessionInfo | null | undefined> {
  const service = sessionService(db)
  if (service.findSession) return service.findSession(account, cwd, sessionId)
  const list = await service.listSessions(account, cwd, fresh ? { fresh: true } : undefined)
  return list ? list.find(session => session.id === sessionId) ?? null : undefined
}

/** Codex는 첫 사용자 메시지 전에는 공식 기록이 없을 수 있다. 확인하지 못하면 undefined. */
export async function officialSessionExists(db: DB, account: Account, cwd: string, sessionId: string): Promise<boolean | undefined> {
  try {
    const found = await findSession(db, account, cwd, sessionId)
    return found === undefined ? undefined : !!found
  } catch (error) {
    log.warn('transcript', `session ${sessionId} info failed: ${String(error)}`)
    return undefined
  }
}
/** 새 리드에게 알릴 직전 리드 세션의 공식 위치(Codex thread/list의 path, Claude는 설정 폴더와 프로젝트 폴더) */
export function sessionLocation(account: Account, cwd: string, sessionId: string, file?: string): HandoffLocation {
  return { provider: account.provider, sessionId, home: path.resolve(account.home), cwd, ...(file ? { path: file } : {}) }
}
