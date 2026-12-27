import { activeLanguage, t } from '../../shared/i18n'
import { fork } from 'node:child_process'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type { Account } from '../adapters/types'
import type { Message, OfficialSession } from '../../shared/ipc-types'
import { CodexAdapter } from '../adapters/codex'
import { codexMethodMissing } from '../adapters/codexFeatures'
import { mapClaudeMessages, parseCodexTurns } from '../transcript'
import { log } from '../log'
import { HANUL_TAG, codexSourceKind, isCodexLeadThread } from './list'
import type { Request as ClaudeRequest } from './claude-reader'
import { ensureSdk } from '../sdk'

/** path: Codex thread/list의 공식 경로(있을 때만) */
export interface SessionInfo extends OfficialSession { fileSize?: number; path?: string; createdAt?: number }
export interface SessionService {
  /** fresh: 기억한 목록을 쓰지 않고 공식 목록을 기다린다(턴이 끝난 뒤처럼 방금 바뀐 것을 봐야 할 때) */
  listSessions(account: Account, cwd: string, options?: { fresh?: boolean; includeArchived?: boolean }): Promise<SessionInfo[] | null>
  findSession?(account: Account, cwd: string, sessionId: string, includeArchived?: boolean): Promise<SessionInfo | null>
  readMessages(account: Account, sessionId: string, cwd: string): Promise<Message[] | null>
  /** 뒤에서 다시 읽은 목록이 바뀌었을 때 */
  onListChanged?(listener: (account: Account, cwd: string, changedSessionIds: ReadonlySet<string>) => void): () => void
  /** 한울 리드 세션 표시(Claude 공식 tagSession 'hanul'). Codex는 source로 구분되어 할 일이 없다 */
  tagLead?(account: Account, sessionId: string, cwd: string): Promise<void>
  /** 대화 지우기 = 공식 보관(Claude archiveSession, Codex thread/archive) */
  archive?(account: Account, sessionId: string, cwd: string): Promise<void>
  unarchive?(account: Account, sessionId: string, cwd: string): Promise<void>
  /** 그 세션이 바뀌었다는 신호(턴 끝·공식 이름 변경): 기억한 목록을 버려 다음 목록 요청이 새로 읽게 한다 */
  invalidate?(account: Account, cwd: string, sessionId: string, reason: string): void
  /** 대화 이름 = 공식 이름(Claude renameSession, Codex thread/name/set) */
  rename?(account: Account, sessionId: string, cwd: string, title: string): Promise<void>
  /** Claude 대화 되돌리기: 그 사용자 메시지 바로 앞까지 공식 forkSession. 새 세션 id(첫 메시지라 앞이 없으면 null) */
  forkBefore?(account: Account, sessionId: string, cwd: string, userMessageId: string): Promise<string | null>
}

/** 공식 SDK는 CLAUDE_CONFIG_DIR(계정 폴더)을 환경 변수에서 읽는다. 스레드는 환경 변수를 따로 가지므로 새 프로세스 없이 계정별로 부른다. */
async function claudeCall(account: Account, request: ClaudeRequest): Promise<any> {
  request = { ...request, sdkUrl: await ensureSdk() }
  const script = path.join(__dirname, 'session-reader.js')
  const env = { ...process.env, CLAUDE_CONFIG_DIR: account.home }
  request = { ...request, language: activeLanguage() }
  return claudeInThread(script, env, request).catch(error => {
    if (!(error instanceof ThreadUnavailable)) throw error
    log.warn('sessions', `reader thread unavailable, using process: ${String(error.cause)}`)
    return claudeInProcess(script, env, request)
  })
}
class ThreadUnavailable extends Error {}
export function claudeInThread(script: string, env: NodeJS.ProcessEnv, request: unknown, timeoutMs = 30000): Promise<any> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try { worker = new Worker(script, { env, workerData: request, stdout: false, stderr: false }) }
    catch (error) { reject(Object.assign(new ThreadUnavailable('thread'), { cause: error })); return }
    let settled = false, answered = false
    const finish = (error?: Error, data?: unknown) => {
      if (settled) return
      settled = true; clearTimeout(timer)
      void worker.terminate()
      if (error) reject(error); else resolve(data)
    }
    const timer = setTimeout(() => finish(new Error('Claude session request timed out')), timeoutMs)
    worker.once('online', () => { answered = true })
    worker.once('error', error => finish(answered ? error : Object.assign(new ThreadUnavailable('thread'), { cause: error })))
    worker.once('exit', code => { if (!settled) finish(new Error(`Claude session reader exited (${code})`)) })
    worker.once('message', (result: any) => finish(result.error ? Object.assign(new Error(result.error), { code: result.code }) : undefined, result.data))
  })
}
function claudeInProcess(script: string, env: NodeJS.ProcessEnv, request: ClaudeRequest): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = fork(script, [], {
      execArgv: [], env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true
    })
    let settled = false
    const finish = (error?: Error, data?: unknown) => {
      if (settled) return
      settled = true; clearTimeout(timer)
      if (error) { child.kill(); reject(error) } else resolve(data)
    }
    const timer = setTimeout(() => finish(new Error('Claude session request timed out')), 30000)
    child.once('error', error => finish(error))
    child.once('exit', code => { if (!settled) finish(new Error(`Claude session reader exited (${code})`)) })
    child.once('message', (result: any) => finish(result.error ? Object.assign(new Error(result.error), { code: result.code }) : undefined, result.data))
    child.send(request)
  })
}

/** 목록 한 번의 결과와 그 변경 판단 값(Claude: 수정 시각+크기, Codex: recencyAt) */
type Listed = { at: number; stamp: string; list: SessionInfo[] }
const sessionStamp = (session: SessionInfo) => JSON.stringify([session.lastModified, session.fileSize, session.title, session.archived])
const stampOf = (list: SessionInfo[]) => JSON.stringify(list.map(session => [session.id, sessionStamp(session)]).sort())
const listKey = (account: Account, cwd: string, archived: boolean) => JSON.stringify([account.provider, account.id, account.home, cwd, archived])
function changedIds(previous: SessionInfo[], current: SessionInfo[]): Set<string> {
  const remaining = new Map(previous.map(session => [session.id, sessionStamp(session)]))
  const changed = new Set<string>()
  for (const session of current) {
    if (remaining.get(session.id) !== sessionStamp(session)) changed.add(session.id)
    remaining.delete(session.id)
  }
  for (const id of remaining.keys()) changed.add(id)
  return changed
}

/**
 * 공식 세션 목록·읽기(한 앱에 하나를 같이 쓴다).
 * 목록은 계정+폴더별로 기억한다: fresh가 아니면 기억한 목록을 바로 돌려주고 뒤에서 다시 읽어(같은 요청은 하나로 합침)
 * 첫 화면은 500ms까지만 기다린다. fresh는 진행 중인 목록을 끝까지 기다리고, 진행 중인 읽기가 없으면 새로 읽는다.
 * 바뀌면 onListChanged로 알리고 실패는 기억하지 않는다.
 */
export class OfficialSessions implements SessionService {
  private listing = new Map<string, Promise<SessionInfo[] | null>>()
  private listed = new Map<string, Listed>()
  private reading = new Map<string, Promise<Message[] | null>>()
  private listeners = new Set<(account: Account, cwd: string, changedSessionIds: ReadonlySet<string>) => void>()
  /** 이 시간 안에 읽은 목록은 뒤에서 다시 읽지 않는다 */
  revalidateMs = 2000
  constructor(private codex = new CodexAdapter(), private claude: (account: Account, request: ClaudeRequest) => Promise<any> = claudeCall) {}
  /** 변경 전에 시작한 읽기도 무효화해 변경 전 결과가 목록에 돌아오지 않게 한다 */
  private forget(account: Account, cwd: string): void {
    for (const archived of [false, true]) {
      const key = listKey(account, cwd, archived)
      this.listed.delete(key)
      this.listing.delete(key)
    }
  }
  private async mutate(name: string, account: Account, sessionId: string, cwd: string, run: () => Promise<unknown>): Promise<void> {
    const start = Date.now()
    log.info('sessions', `${name} ${account.provider} ${sessionId} start`)
    try { await run(); log.info('sessions', `${name} ${account.provider} ${sessionId} done ${Date.now() - start}ms`) }
    catch (error) { log.warn('sessions', `${name} ${account.provider} ${sessionId} failed ${Date.now() - start}ms: ${String(error)}`); throw error }
    finally { this.forget(account, cwd) }
  }
  async tagLead(account: Account, sessionId: string, cwd: string): Promise<void> {
    if (account.provider !== 'claude') return
    await this.mutate('tag', account, sessionId, cwd, () => this.claude(account, { action: 'tag', cwd, sessionId, tag: HANUL_TAG }))
  }
  async archive(account: Account, sessionId: string, cwd: string): Promise<void> {
    await this.mutate('archive', account, sessionId, cwd, () => account.provider === 'claude'
      ? this.claude(account, { action: 'archive', cwd, sessionId })
      : this.codex.threadRequest(account, 'thread/archive', { threadId: sessionId }))
  }
  async unarchive(account: Account, sessionId: string, cwd: string): Promise<void> {
    await this.mutate('unarchive', account, sessionId, cwd, () => account.provider === 'claude'
      ? this.claude(account, { action: 'unarchive', cwd, sessionId })
      : this.codex.threadRequest(account, 'thread/unarchive', { threadId: sessionId }))
  }
  async rename(account: Account, sessionId: string, cwd: string, title: string): Promise<void> {
    await this.mutate('rename', account, sessionId, cwd, () => account.provider === 'claude'
      ? this.claude(account, { action: 'rename', cwd, sessionId, title })
      : this.codex.threadRequest(account, 'thread/name/set', { threadId: sessionId, name: title }))
  }
  async forkBefore(account: Account, sessionId: string, cwd: string, userMessageId: string): Promise<string | null> {
    if (account.provider !== 'claude') throw Object.assign(new Error(t('ai:unsupportedMethod', { name: 'forkSession' })), { code: 'UNSUPPORTED_METHOD' })
    let forked: string | null = null
    await this.mutate('fork', account, sessionId, cwd, async () => { forked = (await this.claude(account, { action: 'fork', cwd, sessionId, messageId: userMessageId }))?.sessionId ?? null })
    return forked
  }
  invalidate(account: Account, cwd: string, sessionId: string, reason: string): void {
    log.info('sessions', `list ${account.provider} ${account.id} invalidated: ${sessionId} ${reason}`)
    this.forget(account, cwd)
  }
  onListChanged(listener: (account: Account, cwd: string, changedSessionIds: ReadonlySet<string>) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private async call<T extends unknown[]>(name: string, account: Account, fn: () => Promise<T>): Promise<T | null> {
    const start = Date.now()
    log.info('sessions', `${name} ${account.provider} ${account.id} start`)
    try {
      const data = await fn()
      log.info('sessions', `${name} ${account.provider} done ${Date.now() - start}ms count=${data.length}`)
      return data
    } catch (error) {
      log.warn('sessions', `${name} ${account.provider} failed ${Date.now() - start}ms; preserving history: ${String(error)}`)
      if (name === 'list' && ((error as NodeJS.ErrnoException).code === 'UNSUPPORTED_METHOD' || codexMethodMissing(error))) throw new Error(t('ai:listUnsupported'))
      return null
    }
  }
  listSessions(account: Account, cwd: string, { fresh = false, includeArchived = false } = {}): Promise<SessionInfo[] | null> {
    if (!includeArchived || account.provider === 'claude') return this.cachedList(account, cwd, fresh, includeArchived)
    return Promise.all([this.cachedList(account, cwd, fresh, false), this.cachedList(account, cwd, fresh, true)])
      .then(([current, archived]) => current && archived ? [...current, ...archived] : current)
  }
  private cachedList(account: Account, cwd: string, fresh: boolean, archived: boolean): Promise<SessionInfo[] | null> {
    const key = listKey(account, cwd, archived)
    const known = this.listed.get(key)
    if (known && !fresh) {
      if (Date.now() - known.at > this.revalidateMs) void this.load(key, account, cwd, archived).catch(() => null)
      log.debug('sessions', `list ${account.provider} ${account.id} from memory (${Date.now() - known.at}ms old)`)
      return Promise.resolve(known.list)
    }
    const loading = this.load(key, account, cwd, archived)
    if (fresh) return loading
    // 첫 목록도 화면을 오래 붙잡지 않는다. 늦게 끝난 목록은 변경 알림으로 다시 그린다.
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(null), 500)
      void loading.then(list => { clearTimeout(timer); resolve(list) }, () => { clearTimeout(timer); resolve(null) })
    })
  }
  private load(key: string, account: Account, cwd: string, archived: boolean): Promise<SessionInfo[] | null> {
    const pending = this.listing.get(key)
    if (pending) return pending
    const listing = this.call('list', account, async () => account.provider === 'claude'
      // Claude: 터미널 /resume 목록 ∪ 한울 리드 표시(reader가 합친다). Codex: 워커(source exec)는 뺀다
      ? (await this.claude(account, { action: 'list', cwd })).filter((session: { archived?: boolean }) => archived || !session.archived).map(claudeSessionInfo)
      : (await this.codex.listSessions(account, cwd, archived)).filter(isCodexLeadThread).map(session => codexSessionInfo(session, archived)))
      .then((list): SessionInfo[] | null | Promise<SessionInfo[] | null> => {
        if (this.listing.get(key) !== listing) return this.listed.get(key)?.list ?? this.load(key, account, cwd, archived)
        if (!list) return null
        const before = this.listed.get(key), stamp = stampOf(list)
        this.listed.set(key, { at: Date.now(), stamp, list })
        if (!before || before.stamp !== stamp) {
          const changed = changedIds(before?.list ?? [], list)
          log.info('sessions', `list ${account.provider} ${account.id} changed sessions=${changed.size}`)
          for (const listener of this.listeners) { try { listener(account, cwd, changed) } catch (e) { log.warn('sessions', `list change listener: ${String(e)}`) } }
        }
        return list
      })
      .finally(() => { if (this.listing.get(key) === listing) this.listing.delete(key) })
    this.listing.set(key, listing)
    return listing
  }

  async findSession(account: Account, cwd: string, sessionId: string, includeArchived = false): Promise<SessionInfo | null> {
    const start = Date.now()
    log.info('sessions', `info ${account.provider} ${account.id} start`)
    try {
      let found: SessionInfo | null
      if (account.provider === 'claude') {
        const session = await this.claude(account, { action: 'info', cwd, sessionId })
        found = session && (includeArchived || session.archived !== true) ? claudeSessionInfo(session) : null
      } else {
        const session = await this.codex.findSession(account, cwd, sessionId)
        found = session && isCodexLeadThread(session) ? codexSessionInfo(session) : null
        if (!session && includeArchived) {
          const archived = await this.codex.findSession(account, cwd, sessionId, true)
          if (archived && isCodexLeadThread(archived)) found = codexSessionInfo(archived, true)
        }
      }
      log.info('sessions', `info ${account.provider} done ${Date.now() - start}ms found=${!!found}`)
      return found
    } catch (error) {
      log.warn('sessions', `info ${account.provider} failed ${Date.now() - start}ms: ${String(error)}`)
      throw error
    }
  }

  readMessages(account: Account, sessionId: string, cwd: string): Promise<Message[] | null> {
    const key = `${account.provider}:${account.id}:${account.home}:${cwd}:${sessionId}`
    const pending = this.reading.get(key)
    if (pending) return pending
    const reading = this.call('read', account, async () => account.provider === 'claude'
      ? mapClaudeMessages(await this.claude(account, { action: 'read', sessionId, cwd }), account.id, cwd)
      : parseCodexTurns(await this.codex.readSession(account, sessionId, cwd), account.id))
      .finally(() => this.reading.delete(key))
    this.reading.set(key, reading)
    return reading
  }
}

function claudeSessionInfo(s: any): SessionInfo {
  return { id: s.sessionId,
    title: s.customTitle || s.summary || s.firstPrompt || '', lastModified: s.lastModified, fileSize: s.fileSize, ...(s.tag ? { tag: s.tag } : {}),
    ...(typeof s.createdAt === 'number' ? { createdAt: s.createdAt } : {}), ...(s.archived === true ? { archived: true } : {}) }
}
function codexSessionInfo(s: any, archived = false): SessionInfo {
  return { id: s.id,
    // 공식 대조(2026-12-15): Codex app-server v2/Thread.ts:62-64·openai/codex codex-rs/rollout/src/list.rs:292 — updatedAt은 rollout 파일 mtime이라 멈출 수 있어 변경 판단은 recencyAt(없으면 updatedAt)을 쓴다.
    title: s.name || s.preview || '', lastModified: (s.recencyAt ?? s.updatedAt) * 1000, ...(typeof s.path === 'string' && s.path ? { path: s.path } : {}),
    ...(typeof s.createdAt === 'number' ? { createdAt: s.createdAt * 1000 } : {}),
    ...(s.source ? { createdBy: codexSourceKind(s.source) } : {}), ...(archived ? { archived: true } : {}) }
}
