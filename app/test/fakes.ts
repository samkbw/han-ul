import { setSessionService } from '../src/main/transcript/sessions'
import { mapClaudeMessages, parseCodexTurns } from '../src/main/transcript'
// Fake adapters and a temp project/DB fixture shared by conversation tests.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import type { McpServerConfig } from '../src/main/adapters/types'
import type { Account, Adapter, AiEvent, LeadInput, OpenOptions, PermissionHandler, Provider, Session, Usage } from '../src/main/adapters/types'
import { EventQueue } from '../src/main/adapters/process'
import { Conversations } from '../src/main/conversation'
import { PermissionQueue } from '../src/main/permission'
import { openDb } from '../src/main/store/db'
import { addProject } from '../src/main/store/projects'


export class FakeSession implements Session {
  settings = { model: 'default', effort: 'default' }
  async readSettings() { return { ...this.settings } }
  async writeSettings(key: 'model' | 'effort', value: string) { this.settings[key] = value }
  sent: string[] = []
  sendOpts: Parameters<Session['send']>[1][] = []
  closeCount = 0
  alive() { return this.closeCount === 0 }
  cancelCount = 0
  handler: PermissionHandler = async () => 'deny'
  private queue?: EventQueue
  private remaining = 0
  private streamingId?: string
  constructor(public sessionId: string, private record: (role: string, text: string, id?: string) => string = () => `${Date.now()}-${Math.random()}`, private provider: Provider = 'claude') {}
  onPermission(handler: PermissionHandler): void { this.handler = handler }
  async submitPrompt(input: LeadInput | undefined = this.sendOpts.at(-1)): Promise<string | undefined> {
    let confirm: (() => void) | undefined
    const note = await input?.leadNote?.(delivered => { confirm = delivered })
    if (note) confirm?.()
    return note
  }
  async *send(text: string, opts?: Parameters<Session['send']>[1]): AsyncIterable<AiEvent> {
    this.remaining = 1
    const id = this.record('user', text, opts?.userMessageId)
    this.sent.push(text)
    this.sendOpts.push(opts)
    const queue = new EventQueue()
    this.queue = queue
    // 실제 AI처럼 받은 사용자 메시지를 공식 기록 ID로 돌려준다
    queue.push({ t: 'user', id, text })
    yield* queue.read()
  }
  async enqueue(text: string, opts?: LeadInput): Promise<void> {
    const id = this.record('user', text, opts?.userMessageId); this.sent.push(text)
    this.queue?.push({ t: 'user', id, text })
    if (this.provider === 'claude') this.remaining++
  }
  emit(event: AiEvent): void {
    if (event.t === 'file') this.record('file', JSON.stringify(event))
    // 실제 AI처럼 완성된 답은 기록 ID로 오고, 앞서 보낸 조각(답 ID)을 바꾼다
    if (event.t === 'text') this.streamingId = event.id
    if (event.t === 'done' && event.text) this.queue!.push({ t: 'reply', id: this.record('assistant', event.text), ...(this.streamingId ? { replaces: this.streamingId } : {}), text: event.text })
    if (event.t === 'done') this.streamingId = undefined
    this.queue!.push(event)
    if (event.t === 'error' || (event.t === 'done' && --this.remaining <= 0)) this.queue!.end()
  }
  async cancel(): Promise<void> { this.cancelCount++; this.emit({ t: 'done', text: '' }) }
  async close(): Promise<void> {
    this.closeCount++
    this.queue?.end()
  }
}

export class FakeAdapter implements Adapter {
  records = new Map<string, any[]>()
  settings = { model: 'default', effort: 'default' }
  revision = 0
  opens: OpenOptions[] = []
  sessions: FakeSession[] = []
  opening?: Promise<void>
  constructor(readonly provider: Provider) {}
  async checkInstalled() { return { installed: true, version: 'test' } }
  async login(_acc: Account): Promise<void> {}
  async loginStatus(_acc: Account): Promise<'ok' | 'logged_out'> { return 'ok' }
  models: string[] | Error = ['account-model']
  async listModels(_acc: Account): Promise<string[]> { if (this.models instanceof Error) throw this.models; return this.models }
  async readUsage(_acc: Account): Promise<Usage> { return { windows: [], checkedAt: 0 } }
  async open(options: OpenOptions): Promise<Session> {
    this.opens.push(options)
    await this.opening
    const sessionId = options.resumeId ?? `${this.provider}-session-${this.sessions.length + 1}`
    if (!this.records.has(sessionId)) this.records.set(sessionId, [])
    const session = new FakeSession(sessionId, (role, text, userMessageId) => {
      const records = this.records.get(session.sessionId) ?? []
      this.records.set(session.sessionId, records)
      const timestamp = new Date().toISOString(), id = this.provider === 'claude' && userMessageId || `${Date.now()}-${Math.random()}`
      if (this.provider === 'claude') records.push({ type: role === 'user' ? 'user' : 'assistant', uuid: id, timestamp,
        message: { content: role === 'user' ? text : role === 'file' ? [{ type: 'tool_use', name: JSON.parse(text).change === 'create' ? 'Write' : 'Edit', input: { file_path: JSON.parse(text).path } }] : [{ type: 'text', text }] } })
      else if (role === 'user') records.push({ id, startedAt: Date.now() / 1000, items: [{ type: 'userMessage', id, content: [{ type: 'text', text }] }] })
      else if (role === 'assistant') { const turn = records.at(-1); if (turn) turn.items.push({ type: 'agentMessage', id, text }) }
      this.revision++
      return id
    }, this.provider)
    session.settings = this.settings
    this.sessions.push(session)
    return session
  }
}

export const tick = () => new Promise<void>(resolve => setImmediate(resolve))
export async function waitFor(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 2000
  while (!condition()) {
    assert.ok(Date.now() < deadline, '시험 상태가 2초 안에 완료되어야 합니다.')
    await tick()
  }
}

export function fixture() {
  const testRoot = path.resolve(__dirname, '../.tmp-test')
  mkdirSync(testRoot, { recursive: true })
  const dir = mkdtempSync(path.join(testRoot, '.conversation-'))
  const cwd = path.join(dir, '한글 프로젝트')
  mkdirSync(cwd)
  const file = path.join(dir, 'han-ul.db')
  let db = openDb(file)
  const project = addProject(db, '한글 프로젝트', cwd)
  const adapters = { claude: new FakeAdapter('claude'), codex: new FakeAdapter('codex') }
  const notifications: { id: string; event: import('../src/shared/ipc-types').ChatEvent['event'] }[] = []
  const permissions = new PermissionQueue(() => undefined)
  const services: Conversations[] = []
  const createService = () => {
    const service = new Conversations(db, dir, permissions, (id, event) => {
      notifications.push({ id, event })
    }, adapters)
    setSessionService(db, {
      async listSessions(account) { const adapter = adapters[account.provider]; return [...adapter.records.keys()].map(id => ({ id, title: id, lastModified: adapter.revision })) },
      async readMessages(account, sessionId, cwd) { const records = adapters[account.provider].records.get(sessionId) ?? []; return account.provider === 'claude' ? mapClaudeMessages(records, account.id, cwd) : parseCodexTurns(records, account.id) }
    })
    services.push(service)
    return service
  }
  return { dir, cwd, get db() { return db }, project, adapters, notifications, permissions, createService,
    reopenDatabase() { db.close(); db = openDb(file) },
    async cleanup() {
      for (const service of services) await service.close()
      await tick()
      db.close()
      assert.ok(dir.startsWith(path.join(testRoot, '.conversation-')))
      await rm(dir, { recursive: true, force: true })
    }
  }
}


/** 한울 도구 설정으로 브리지에 직접 요청한다(연결기 설정이면 연결 파일의 포트·토큰을 쓴다) */
export function postMcp(server: McpServerConfig, body: unknown): Promise<Response> {
  if ('url' in server) return fetch(server.url, { method: 'POST', body: JSON.stringify(body) })
  const found = JSON.parse(readFileSync(server.args[1], 'utf8')) as { port: number; token: string }
  return fetch(`http://127.0.0.1:${found.port}/${server.args[2]}`, { method: 'POST', headers: { 'X-Hanul-Token': found.token }, body: JSON.stringify(body) })
}
