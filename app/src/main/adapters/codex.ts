import { stripVTControlCharacters } from 'node:util'
import { t } from '../../shared/i18n'
import { CodexProxyTransport } from './codexProxyTransport'
import { CodexRemoteControl } from './codexRemoteControl'
import { sharedCodexDaemon } from './codexDaemon'
import { CodexQueue } from './codexQueue'
import { followUpModes } from '../../shared/codexFollowups'
import path from 'node:path'
import { cancelPermissionRequest } from '../permission'
import { detectCodexFeatures, noCodexFeatures, persistCodexFeatures, codexFeatureNames, experimentalFeatures, type CodexFeatures, type FeatureName } from './codexFeatures'
import { codexInput } from '../attachments'
import { codexMcpArgs } from './mcpArgs'
import { createInterface } from 'node:readline'
import { turnTiming } from './timing'
import { errMsg, log, logOp } from '../log'
import { webUrl } from '../browser/url'
import { randomUUID } from 'node:crypto'
import { codexSubagentEvents, codexSubagentTurn, type CodexSubagents } from './subagent'
import { openCodexExecWorker } from './codexExec'
import { aiError, command, EventQueue, killChild, lines, spawnCli, write, type SpawnCli } from './process'
import { codexCommands } from '../commands'
import { codexClientCommands, codexCommandAvailable, codexSlash } from '../commands/codexSlash'
import { parseCodexStatus } from '../accounts/loginInfo'
import { chatPermissionModes } from '../accounts/permissions'
import type { AccountPrivacy, PrivacyKey } from '../../shared/accountPrivacy'
import type { ActiveInputSession, CodexIdeContext, ProgramSettings, ProgramSettingsSession, LoginInfo, LoginStatus, ModelInfo, SlashCommand } from '../../shared/ipc-types'
import { codexModelInfo, unionEfforts } from './modelInfo'
import { codexAssistantText, codexTurnElapsed, contextUsage, elicitationCard, fileChangeList, officialFields } from './types'
import { codexActivityWithDiffs } from '../progress/activityDiffs'
import { codexToolTitles, readCodexToolTitles } from './codexToolTitles'
import type { Account, Adapter, AiErrorCode, LeadInput, McpServerConfig, OpenOptions, PermissionHandler, ProviderCheck, Session, Usage, UsageBlock } from './types'

export function codexSettings(value: any): ProgramSettings {
  return { model: value.config?.model ?? 'default', effort: value.config?.model_reasoning_effort ?? 'default' }
}

function codexPrivacy(config: { analytics?: { enabled?: boolean }; feedback?: { enabled?: boolean } | null } | undefined): AccountPrivacy {
  const values: AccountPrivacy = {}
  if (typeof config?.analytics?.enabled === 'boolean') values.analytics = config.analytics.enabled
  if (config?.feedback === null) values.feedback = true // 공식 기본값
  else if (typeof config?.feedback?.enabled === 'boolean') values.feedback = config.feedback.enabled
  return values
}

function additionalIdeContext(context?: CodexIdeContext) {
  const relativePath = (value?: string) => {
    if (typeof value !== 'string' || !value || path.win32.parse(value).root || /[\0\r\n]/.test(value)) return
    const relative = value.replaceAll('\\', '/')
    if (!relative.split('/').includes('..')) return relative
  }
  const activePath = relativePath(context?.activeFile?.path)
  let value = activePath ? `\n## Active file: ${activePath}\n` : ''
  const selection = context?.activeFile?.selectedText
  if (activePath && typeof selection === 'string' && selection) value += `\n## Active selection of the file:\n${selection.slice(0, 200_000)}`
  const tabs = (Array.isArray(context?.openTabs) ? context.openTabs : []).slice(0, 5).flatMap(tab => {
    const tabPath = relativePath(tab?.path)
    return tabPath && typeof tab?.label === 'string' ? [`- ${tab.label}: ${tabPath}\n`] : []
  })
  if (tabs.length) value += `\n## Open tabs:\n${tabs.join('')}`
  return value ? { ide_context: { kind: 'untrusted', name: 'ide_context', value: `# Context from my IDE setup:\n${value}` } } : {}
}

export { fileChangeList } from './types'

export class CodexFollowupTurnEnded extends Error {
  constructor(options?: ErrorOptions) { super(t('ai:codexIdle'), options) }
}

/** 공식 CodexErrorInfo 값. 연결 오류는 함께 오는 HTTP 상태 코드로 본다 */
export function codexErrorCode(info: unknown): AiErrorCode {
  if (info === 'unauthorized') return 'not_logged_in'
  if (info === 'modelNotFound') return 'model'
  if (info === 'rateLimitExceeded') return 'limit'
  if (info && typeof info === 'object' && Object.values(info).some(detail => detail?.httpStatusCode === 401)) return 'not_logged_in'
  return 'process'
}

/** 공식 CodexErrorInfo 중 사용·지출 한도에 막힌 코드. 잠깐 몰림(rateLimitExceeded·serverOverloaded)은 막힘이 아니다 */
export function codexBlock(info: unknown): UsageBlock | undefined {
  if (info === 'usageLimitExceeded') return { reason: t('ai:usageLimit') }
  if (info === 'apiKeySpendLimitExceeded' || info === 'projectSpendLimitExceeded' || info === 'organizationSpendLimitExceeded' || info === 'gatewaySpendLimitExceeded') return { reason: t('ai:spendingLimit') }
}

export function codexUsage(raw: any): Usage {
  const r = raw.rateLimits ?? raw
  const blocked: UsageBlock | undefined = r.spendControlReached === true
    ? { reason: t('ai:spendingLimit'), ...(typeof r.individualLimit?.resetsAt === 'number' ? { resetsAt: r.individualLimit.resetsAt } : {}) }
    : typeof r.rateLimitReachedType === 'string' ? { reason: /credits_depleted$/.test(r.rateLimitReachedType) ? t('ai:credits') : t('ai:usageLimit') } : undefined
  return { ...(!r.primary && !r.secondary && r.credits?.unlimited === true ? { unlimited: true as const } : {}), ...(blocked ? { blocked } : {}), windows: ['primary', 'secondary'].filter(k => r[k]).map(k => {
    const minutes = r[k].windowDurationMins
    const label = !minutes ? k : minutes % 1440 === 0 ? t('ai:days', { value: minutes / 1440 }) : minutes % 60 === 0 ? t('ai:hours', { value: minutes / 60 }) : t('ai:minutes', { value: minutes })
    return { label, percent: r[k].usedPercent, resetsAt: r[k].resetsAt, ...(typeof minutes === 'number' ? { minutes } : {}) }
  }), plan: r.planType, checkedAt: Date.now() }
}

export class Rpc {
  child!: ReturnType<SpawnCli>
  private threads = new Set<string>()
  private transport?: CodexProxyTransport
  receive: (m: any) => void = () => undefined
  failed: (message: string) => void = () => undefined
  private sequence = 0
  private pending = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private dead?: string
  constructor(private spawnFn: SpawnCli, private acc: Account, private cwd?: string, private servers: McpServerConfig[] = [], public proxy = false, public unsubscribe = proxy, private diagnostic?: (line: string) => void) { this.start() }
  private start() {
    const { spawnFn, acc, cwd, servers } = this
    const args = codexMcpArgs(servers)
    // 개발 앱 시험 전용: 사용자 Codex 설정을 쓰지 않고 공식 -c 옵션으로 시험 모델을 고른다(설치본은 process.defaultApp이 없음)
    const testModel = process.defaultApp ? process.env.HANUL_TEST_CODEX_MODEL : undefined
    if (testModel) args.push('-c', `model=${JSON.stringify(testModel)}`)
    log.info('codex', `transport ${this.proxy ? 'shared daemon proxy' : 'own app-server'} start`)
    const child = spawnFn('codex', ['app-server', ...(this.proxy ? ['proxy'] : []), ...args], acc, cwd)
    this.child = child
    if (this.diagnostic) {
      const output = createInterface({ input: child.stderr })
      output.on('line', line => { if (this.child === child) this.diagnostic?.(line) })
      child.once('exit', () => output.close())
      child.once('error', () => output.close())
    }
    const fail = (message: string) => {
      if (this.child !== child) return
      this.dead = message
      this.transport?.close()
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(message)) }
      this.pending.clear(); this.failed(message)
    }
    this.child.once('error', e => fail(e.message))
    this.child.once('exit', code => fail(`Codex process exited (${code})`))
    const receive = (m: any) => {
      if (m.id !== undefined && !m.method) {
        const p = this.pending.get(m.id)
        if (p) { clearTimeout(p.timer); this.pending.delete(m.id); m.error ? p.reject(Object.assign(new Error(m.error.message), { code: m.error.code })) : p.resolve(m.result) }
      } else this.receive(m)
    }
    if (this.proxy) this.transport = new CodexProxyTransport(this.child, receive, fail)
    else lines(this.child, receive)
  }
  call(method: string, params: unknown): Promise<any> {
    if (this.dead) return Promise.reject(new Error(this.dead))
    const id = ++this.sequence
    return new Promise<any>((resolve, reject) => {
      // 공식 대조(2026-12-15): OpenAI Codex VS Code 확장 26.1123.101703 out/extension.js:1616 — 로컬 app-server 요청 기본 제한은 120초다.
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex ${method} timed out`)) }, this.proxy && method === 'initialize' ? 15000 : 120000)
      this.pending.set(id, { resolve, reject, timer })
      try { this.write({ id, method, params }) }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error as Error) }
    }).then(result => {
      if (['thread/start', 'thread/resume', 'thread/fork'].includes(method) && result?.thread?.id) this.threads.add(result.thread.id)
      return result
    })
  }
  async init(experimental = false, allowPrivateFallback = true): Promise<any> {
    const failed = this.failed
    this.failed = () => undefined
    try {
      try { if (this.transport) await logOp('codex', 'proxy WebSocket', () => this.transport!.ready); return await this.initialize(experimental) }
      catch (error) {
        if (!this.proxy || !allowPrivateFallback) throw error
        log.warn('codex', `shared daemon proxy error; using own app-server: ${String(error)}`)
        this.transport?.close()
        this.transport = undefined
        await killChild(this.child)
        this.proxy = false
        this.unsubscribe = false
        this.dead = undefined
        this.start()
        return await this.initialize(experimental)
      }
    } finally { this.failed = failed }
  }
  private async initialize(experimental: boolean): Promise<any> {
    const result = await this.call('initialize', { clientInfo: { name: 'han-ul', version: '0.1.0' }, ...(experimental ? { capabilities: { experimentalApi: true } } : {}) })
    if (this.dead) throw new Error(this.dead)
    this.write({ method: 'initialized', params: {} })
    return result
  }
  write(message: unknown) { if (this.transport) this.transport.send(message); else write(this.child, message) }
  async close(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        Promise.all([...this.unsubscribe ? this.threads : []].map(async threadId => {
          try { await logOp('codex', `thread/unsubscribe ${threadId}`, () => this.call('thread/unsubscribe', { threadId })) }
          catch (error) { log.warn('codex', `thread/unsubscribe error: ${String(error)}`) }
        })),
        new Promise<void>(resolve => { timer = setTimeout(resolve, 3000) })
      ])
    } finally { clearTimeout(timer) }
    this.threads.clear()
    this.transport?.close()
    await killChild(this.child)
  }
}

type QueryConnection = { rpc: Rpc; ready: Promise<void>; closing?: Promise<void> }
type QueryConnections = { connections: Map<string, QueryConnection>; loggingOut: Set<string>; logins: Map<string, number> }
// 계정 설정과 공식 세션 목록이 서로 다른 어댑터를 써도 같은 실행기로 조회한다.
const queryConnections = new WeakMap<SpawnCli, QueryConnections>()

export class CodexAdapter implements Adapter {
  readonly provider = 'codex' as const
  async connectMcp(acc: Account, cwd: string, options?: { experimental?: boolean; /** 물을 화면이 없는 연결: 서버가 보낸 요청을 거절로 답한다 */ declineRequests?: boolean; failed?: (message: string) => void; notification?: (method: string, params: unknown) => void }) {
    const rpc = new Rpc(this.spawnFn, acc, cwd)
    let initialized = false, failure: string | undefined
    rpc.failed = message => { failure = message; if (initialized) options?.failed?.(message) }
    rpc.receive = m => {
      if (!m.method) return
      if (m.id === undefined) options?.notification?.(m.method, m.params)
      else if (options?.declineRequests) rpc.write({ id: m.id, ...(m.method === 'mcpServer/elicitation/request'
        ? { result: { action: 'decline', content: null } } : { error: { code: -32601, message: 'Not supported' } }) })
    }
    try {
      await rpc.init(options?.experimental)
      if (failure) throw new Error(failure)
    } catch (e) { await rpc.close(); throw e }
    initialized = true
    return { call: (method: string, params: unknown) => rpc.call(method, params), close: () => rpc.close() }
  }
  private featureNotices = new Set<string>()
  private sharedMcpReload?: Promise<unknown>
  private queries: QueryConnections
  constructor(private spawnFn: SpawnCli = spawnCli, private featureFile?: string, private notice: (message: string, account: Account, conversationId?: string) => void = () => undefined, private openUrl: (url: string) => Promise<void> = async () => { throw new Error(t('ai:browserFailed')) }, private featureLoader?: (acc: Account) => Promise<CodexFeatures>) {
    this.queries = queryConnections.get(spawnFn) ?? { connections: new Map(), loggingOut: new Set(), logins: new Map() }
    queryConnections.set(spawnFn, this.queries)
  }
  private installed?: Promise<{ installed: boolean; version?: string }>
  // 외부 로그인 변경은 실행 중인 app-server에 반영되지 않아 check와 loginInfo는 매번 새 연결로 읽는다.
  async check(acc: Account): Promise<ProviderCheck> {
    const rpc = new Rpc(this.spawnFn, acc)
    let installed: { installed: boolean; version?: string } = { installed: false }
    try {
      const init = await rpc.init()
      const version = init.userAgent?.match(/^\S+\/([^ ]+)/)?.[1]
      installed = { installed: true, version: version ? `codex-cli ${version}` : undefined }
      this.installed = Promise.resolve(installed)
      const account = await rpc.call('account/read', { refreshToken: false })
      const login = account.account ? 'ok' as const : 'logged_out' as const
      if (login === 'logged_out') return { ...installed, login }
      const catalog = this.remember(acc, this.readCatalog(acc, rpc))
      try {
        await catalog
        return { ...installed, login, models: await this.listModels(acc), modelInfo: await this.listModelInfo(acc, true), efforts: await this.listEfforts(acc) }
      } catch { return { ...installed, login, efforts: ['default'] } }
    } catch (e) {
      log.warn('codex', `check: ${String(e)}`)
      // 실행 파일이 없으면 설치 안 됨. 실행됐는데 답을 못 받았으면 로그인 안 됨이 아니라 확인하지 못한 것이다
      if (!installed.installed && !rpc.child.pid) return { ...installed, login: 'logged_out' }
      return { ...installed, installed: true, login: 'unknown' }
    } finally { await rpc.close() }
  }
  checkInstalled() { return this.installed ??= this.probeInstalled() }
  private async probeInstalled() {
    try { return { installed: true, version: await command(this.spawnFn, 'codex', ['--version']) } }
    catch { return { installed: false } }
  }
  private logins = new Map<string, { rpc: Rpc; loginId?: string; ready?: () => void }>()
  /** 공식 app-server 로그인(account/login/start chatgpt → authUrl을 브라우저로 열고 account/login/completed를 기다린다) */
  async login(acc: Account): Promise<void> {
    const start = Date.now()
    // 켜진 app-server는 다른 프로세스에서 한 로그인을 모른다. 기본 계정은 대화들이 함께 쓰는 공용 서버 안에서 로그인한다.
    const daemon = this.spawnFn === spawnCli ? await sharedCodexDaemon(acc) : undefined
    if (this.logins.has(acc.id)) throw new Error(t('ai:loginActive'))
    const rpc = new Rpc(this.spawnFn, acc, undefined, [], daemon?.ready === true)
    const entry: { rpc: Rpc; loginId?: string; ready?: () => void } = { rpc }
    this.logins.set(acc.id, entry)
    log.info('codex', `login start ${acc.id}`)
    try {
      // 시작 응답(loginId)보다 먼저 온 완료 알림은 모아 두었다가 loginId가 정해지면 판단한다
      const early: any[] = []
      let settle: (p: any) => void = p => { early.push(p) }
      const done = new Promise<void>((resolve, reject) => {
        const judge = (p: any) => {
          if (p.loginId && p.loginId !== entry.loginId) return
          p.success ? resolve() : reject(new Error(p.error || t('ai:loginFailed')))
        }
        rpc.receive = m => { if (m.method === 'account/login/completed') settle(m.params ?? {}) }
        entry.ready = () => { settle = judge; early.splice(0).forEach(judge) }
        rpc.failed = message => reject(new Error(entry.loginId === undefined ? message : t('ai:loginInterrupted', { message: message })))
      })
      done.catch(() => undefined)
      await rpc.init()
      const result = await rpc.call('account/login/start', { type: 'chatgpt' })
      entry.loginId = result?.loginId
      entry.ready?.()
      if (typeof result?.authUrl !== 'string') throw new Error(t('ai:loginUrl'))
      await this.openUrl(webUrl(result.authUrl))
      await done
      const key = this.accountKey(acc)
      this.queries.logins.set(key, (this.queries.logins.get(key) ?? 0) + 1)
      await this.closeQuery(acc, 'login')
      log.info('codex', `login done ${acc.id} duration=${Date.now() - start}ms`)
    } catch (e) {
      log.warn('codex', `login error ${acc.id} duration=${Date.now() - start}ms: ${e instanceof Error ? e.message : String(e)}`)
      throw e
    } finally { this.logins.delete(acc.id); await rpc.close() }
  }
  /** 진행 중인 로그인을 공식 account/login/cancel로 취소한다 */
  async cancelLogin(acc: Account): Promise<boolean> {
    const entry = this.logins.get(acc.id)
    if (!entry) return false
    log.info('codex', `login cancel ${acc.id}`)
    try { if (entry.loginId) await entry.rpc.call('account/login/cancel', { loginId: entry.loginId }) }
    catch (e) { log.warn('codex', `login cancel ${acc.id}: ${e instanceof Error ? e.message : String(e)}`) }
    entry.rpc.failed(t('ai:loginCancelled'))
    await entry.rpc.close()
    return true
  }
  async loginStatus(acc: Account): Promise<LoginStatus> {
    const { loggedIn } = await this.loginInfo(acc)
    return loggedIn === null ? 'unknown' : loggedIn ? 'ok' : 'logged_out'
  }
  private closeQuery(acc: Account, reason: string, entry = this.queries.connections.get(this.accountKey(acc))): Promise<void> | undefined {
    if (!entry) return
    if (entry.closing) return entry.closing
    const key = this.accountKey(acc), start = Date.now()
    entry.closing = entry.rpc.close().catch(error => {
      log.warn('codex', `query close ${acc.id}: ${String(error)}`)
    }).finally(() => {
      this.queries.connections.delete(key)
      log.info('codex', `query closed ${acc.id} (${reason}) duration=${Date.now() - start}ms`)
    })
    return entry.closing
  }
  private async queryConnection(acc: Account): Promise<QueryConnection> {
    const key = this.accountKey(acc), { connections, loggingOut } = this.queries
    if (loggingOut.has(key)) throw new Error(t('ai:disconnecting'))
    const current = connections.get(key)
    if (current?.closing) {
      await current.closing
      return this.queryConnection(acc)
    }
    if (current) {
      log.debug('codex', `query reuse ${acc.id}`)
      return current
    }
    const start = Date.now()
    log.info('codex', `query connect ${acc.id}`)
    const rpc = new Rpc(this.spawnFn, acc)
    const entry: QueryConnection = { rpc, ready: Promise.resolve().then(() => rpc.init()).then(() => {
      log.info('codex', `query connected ${acc.id} duration=${Date.now() - start}ms`)
    }).catch(async error => {
      await this.closeQuery(acc, 'initialization failure', entry)
      throw error
    }) }
    connections.set(key, entry)
    const failed = (message: string) => {
      if (entry.closing) return
      log.warn('codex', `query connection ${acc.id} failed duration=${Date.now() - start}ms: ${message}`)
      void this.closeQuery(acc, 'process failure', entry)
    }
    rpc.failed = failed
    rpc.child.stdin.once('error', error => failed(error.message))
    rpc.child.stdin.once('close', () => failed('Codex query input closed'))
    rpc.child.stdout.once('close', () => failed('Codex query output closed'))
    return entry
  }
  private async withQuery<T>(acc: Account, method: string, run: (rpc: Rpc) => Promise<T>): Promise<T> {
    const start = Date.now()
    try {
      const entry = await this.queryConnection(acc)
      await entry.ready
      if (entry.closing) throw new Error(t('ai:connectionClosed'))
      const result = await run(entry.rpc)
      log.debug('codex', `query ${method} ${acc.id} done duration=${Date.now() - start}ms`)
      return result
    } catch (error) {
      log.warn('codex', `query ${method} ${acc.id} failed duration=${Date.now() - start}ms: ${String(error)}`)
      throw error
    }
  }
  private query(acc: Account, method: string, params: unknown = {}): Promise<any> {
    return this.withQuery(acc, method, rpc => rpc.call(method, params))
  }
  async readPrivacy(acc: Account): Promise<AccountPrivacy> {
    return codexPrivacy((await this.query(acc, 'config/read', { includeLayers: false })).config)
  }
  async writePrivacy(acc: Account, key: PrivacyKey, enabled: boolean): Promise<void> {
    if (key !== 'analytics' && key !== 'feedback') throw new Error(t('ai:unavailableSetting'))
    await this.withQuery(acc, 'config/value/write', async rpc => {
      const { config, layers } = await rpc.call('config/read', { includeLayers: true })
      if (codexPrivacy(config)[key] === undefined) throw new Error(t('ai:readSetting'))
      const expectedVersion = layers?.find((layer: { name: { type: string }; version: string }) => layer.name.type === 'user')?.version
      const result = await rpc.call('config/value/write', { keyPath: `${key}.enabled`, value: enabled, mergeStrategy: 'replace', expectedVersion })
      if (result.status === 'okOverridden') throw new Error(t('ai:settingOverride'))
      if (result.status !== 'ok') throw new Error(t('ai:saveSetting'))
    })
  }
  async findSession(acc: Account, cwd: string, sessionId: string, archived = false): Promise<any | null> {
    const page = await this.query(acc, 'thread/list', { cwd, sourceKinds: ['cli', 'exec', 'appServer', 'vscode'], includedThreadIds: [sessionId], ...(archived ? { archived } : {}) })
    return page.data.find((thread: any) => thread.id === sessionId) ?? null
  }
  async listSessions(acc: Account, cwd: string, archived = false): Promise<any[]> {
    return this.withQuery(acc, 'thread/list', async rpc => {
      const data: any[] = []
      let cursor: string | undefined
      do {
        const page = await rpc.call('thread/list', { cwd, sourceKinds: ['cli', 'exec', 'appServer', 'vscode'], ...(archived ? { archived } : {}), ...(cursor ? { cursor } : {}) })
        data.push(...page.data); cursor = page.nextCursor ?? undefined
      } while (cursor)
      return data
    })
  }
  /** 대화 목록용 공식 thread 요청. 공식 요청이 없으면 app-server 오류가 그대로 올라간다 */
  async threadRequest(acc: Account, method: 'thread/archive' | 'thread/unarchive' | 'thread/name/set', params: Record<string, unknown>): Promise<unknown> {
    return this.query(acc, method, params)
  }
  /** 로드된 기록은 끝까지 페이지로 읽고, 로드되지 않은 기록은 공식 rollout 읽기를 쓴다. resume은 기록 조회에 쓰지 않는다. */
  async readSession(acc: Account, threadId: string, _cwd: string): Promise<unknown[]> {
    return this.withQuery(acc, 'thread/turns/list', async rpc => {
      const turns: unknown[] = []
      let cursor: string | undefined, pages = 0
      do {
        let page
        try { page = await rpc.call('thread/turns/list', { threadId, itemsView: 'full', sortDirection: 'asc', ...(cursor ? { cursor } : {}) }) }
        catch (error) {
          if (pages || !(error instanceof Error) || !/thread not loaded/i.test(error.message)) throw error
          const result = await rpc.call('thread/read', { threadId, includeTurns: true })
          log.info('codex', `thread/read ${threadId}: ${result.thread.turns.length} turns from unloaded history`)
          return result.thread.turns
        }
        turns.push(...(Array.isArray(page?.data) ? page.data : [])); cursor = page?.nextCursor ?? undefined; pages++
      } while (cursor)
      log.info('codex', `thread/turns/list ${threadId}: ${turns.length} turns in ${pages} pages`)
      return turns
    })
  }
  async readSubagent(acc: Account, threadId: string): Promise<unknown[]> {
    const result = await this.query(acc, 'thread/read', { threadId, includeTurns: true })
    return result.thread.turns
  }
  async loginInfo(acc: Account): Promise<LoginInfo> {
    let rpc: Rpc | undefined
    try {
      rpc = new Rpc(this.spawnFn, acc)
      await rpc.init()
      const account = await rpc.call('account/read', { refreshToken: false })
      return parseCodexStatus(account)
    } catch (e) {
      log.warn('codex', `login info ${acc.id}: ${String(e)}`)
      return { ...parseCodexStatus(null, e instanceof Error ? e.message : String(e)), loggedIn: null }
    }
    finally { await rpc?.close() }
  }
  async logout(acc: Account): Promise<void> {
    const key = this.accountKey(acc)
    if (this.queries.loggingOut.has(key)) throw new Error(t('ai:disconnecting'))
    this.queries.loggingOut.add(key)
    try {
      await this.closeQuery(acc, 'logout')
      await command(this.spawnFn, 'codex', ['logout'], acc)
    } finally {
      this.catalogs.delete(key)
      this.defaults.delete(key)
      this.queries.loggingOut.delete(key)
    }
  }
  private loadFeatures(acc: Account): Promise<CodexFeatures> {
    return (this.featureLoader ? this.featureLoader(acc) : this.spawnFn === spawnCli ? detectCodexFeatures(this.spawnFn, acc, this.featureFile) : Promise.resolve(noCodexFeatures())).catch(e => { log.warn('codex', `feature probe error: ${String(e)}`); return noCodexFeatures() })
  }
  async listCommands(acc: Account, cwd: string): Promise<SlashCommand[]> {
    const { shapes } = await this.loadFeatures(acc)
    const commands = codexClientCommands.filter(c => codexCommandAvailable(codexSlash('/' + c.name)!.method, shapes.methods))
    return [...commands, ...codexCommands(await this.query(acc, 'skills/list', { cwds: [cwd], forceReload: true }))]
  }
  /** 계정마다 model/list 결과(실패는 기억하지 않는다) */
  private catalogs = new Map<string, Promise<any[]>>()
  private defaults = new Map<string, string | undefined>()
  private accountKey(acc: Account): string { return JSON.stringify([acc.id, acc.home]) }
  private defaultModel(acc: Account): string | undefined { return this.defaults.get(this.accountKey(acc)) }
  private remember(acc: Account, work: Promise<any[]>): Promise<any[]> {
    const key = this.accountKey(acc)
    this.catalogs.set(key, work)
    work.catch(e => { log.warn('codex', `model/list ${acc.id}: ${String(e)} (not kept)`); if (this.catalogs.get(key) === work) this.catalogs.delete(key) })
    return work
  }
  private async readCatalog(acc: Account, rpc: Rpc): Promise<any[]> {
    const data: any[] = []
    let cursor: string | undefined
    do {
      const page = await rpc.call('model/list', { includeHidden: true, ...(cursor ? { cursor } : {}) })
      data.push(...page.data)
      cursor = page.nextCursor ?? undefined
    } while (cursor)
    this.defaults.set(this.accountKey(acc), data.find((m: any) => m.isDefault)?.model)
    return data
  }
  private models(acc: Account): Promise<any[]> {
    return this.catalogs.get(this.accountKey(acc)) ?? this.remember(acc, this.withQuery(acc, 'model/list', rpc => this.readCatalog(acc, rpc)))
  }
  /** Only models the account can pick: hidden catalog entries are left out. */
  async listModels(acc: Account): Promise<string[]> {
    return (await this.listModelInfo(acc)).map(m => m.value).filter(v => v !== 'default')
  }
  async listModelInfo(acc: Account, includeHidden = false): Promise<ModelInfo[]> {
    const raw = await this.models(acc)
    const info = codexModelInfo(raw)
    log.info('codex', `model list from model/list: ${raw.length} total, ${info.filter(m => m.hidden).length} hidden`)
    return includeHidden ? info : info.filter(m => !m.hidden)
  }
  async supportsImages(acc: Account, model: string): Promise<boolean> {
    const models = (await this.models(acc))
    const selected = models.find((m: any) => model === 'default' ? m.isDefault : m.model === model)
    return !selected?.inputModalities || selected.inputModalities.includes('image')
  }
  async listEfforts(acc: Account): Promise<string[]> {
    return unionEfforts(await this.listModelInfo(acc))
  }
  async followupModes(acc: Account) {
    const features = await detectCodexFeatures(this.spawnFn, acc, this.featureFile)
    return followUpModes.filter(mode => features.enabled[(mode === 'queue' ? 'thread/queue' : `turn/${mode}`) as FeatureName])
  }
  async readUsage(acc: Account): Promise<Usage> {
    let raw: any
    try { raw = await this.query(acc, 'account/rateLimits/read') }
    catch (error) {
      // 구독 로그인이 아니면 Codex가 사용량 조회를 거절한다. 공식 계정 종류로 한도 없는 계정인지 확인한다
      const type = (await this.query(acc, 'account/read', { refreshToken: false })).account?.type
      if (typeof type !== 'string' || type === 'chatgpt') throw error
      log.info('codex', `usage ${acc.id}: no plan limits (account type ${type})`)
      return { windows: [], unlimited: true, checkedAt: Date.now() }
    }
    const read = codexUsage(raw)
    if (!read.windows.length) log.info('codex', `usage ${acc.id}: no windows, unlimited=${!!read.unlimited} fields=${Object.entries(raw.rateLimits ?? raw).filter(([, v]) => v != null).map(([k]) => k).join(',')}`)
    return read
  }
  async failureBlock(acc: Account, sessionId: string): Promise<UsageBlock | undefined> {
    try {
      const { thread } = await this.query(acc, 'thread/read', { threadId: sessionId, includeTurns: true })
      const info = thread.turns.at(-1)?.error?.codexErrorInfo
      log.info('codex', `failed turn ${sessionId} code=${JSON.stringify(info ?? null)}`)
      return codexBlock(info)
    } catch (error) { log.warn('codex', `failed turn ${sessionId} code unavailable: ${String(error)}`) }
  }
  async open(opts: OpenOptions): Promise<Session> {
    // 워커는 공식 `codex exec`로 돌린다(source 'exec' → 세션 목록에서 빠짐, 허용 창 없음). 리드만 app-server를 쓴다
    if (opts.role === 'worker') return openCodexExecWorker(this.spawnFn, opts)
    const features = await this.loadFeatures(opts.acc)
    const off = (name: FeatureName, reason: string) => {
      features.enabled[name] = false
      persistCodexFeatures(features, this.featureFile)
      log.warn('codex', `codex feature ${name} off: ${reason}`)
      if (!['thread/queue', 'turn/steer', 'turn/interrupt', 'thread/backgroundTerminals/list'].includes(name) && (this.spawnFn === spawnCli || this.featureLoader) && !this.featureNotices.has(`${features.version}:${name}`)) { this.featureNotices.add(`${features.version}:${name}`); this.notice(t('ai:featureOff', { name: name }), opts.acc, opts.conversationId) }
    }
    for (const name of codexFeatureNames) if (name !== 'additionalContext' && !features.enabled[name]) off(name, 'installed schema does not support the expected shape')
    const daemon = this.spawnFn === spawnCli ? await sharedCodexDaemon(opts.acc) : undefined
    const proxy = daemon?.ready === true
    let remoteChanged = () => undefined as void
    const remote = new CodexRemoteControl((method, params) => rpc.call(method, params), () => remoteChanged())
    const diagnostic = (line: string) => remote.observeDiagnostic(line)
    let rpc = new Rpc(this.spawnFn, opts.acc, opts.cwd, opts.mcpServers, proxy, proxy, diagnostic)
    const adapter = this
    const loginKey = this.accountKey(opts.acc), openedLogin = this.queries.logins.get(loginKey)
    let itemId: string | undefined
    const approvalItems = new Map<string, Record<string, unknown>>()
    const seenSubagents = new Set<string>()
    const subagents: CodexSubagents = new Map()
    let subagentsChanged = () => {}
    const subagentEvents = (events: ReturnType<typeof codexSubagentEvents>) => {
      for (const e of events) { log.info('codex', `subagent ${e.state} ${e.id} active=${!!queue}`); queue?.push(e) }
      if (events.length) subagentsChanged()
    }
    let handler: PermissionHandler = async () => 'deny'
    let historyChanged: () => void = () => undefined
    let queue: EventQueue | undefined
    const resumedStreams: EventQueue[] = []
    let timing: ReturnType<typeof turnTiming.getStore>
    let turnStarted: Promise<void> = Promise.resolve()
    // 가장 최근 send의 공식 turn/start 응답. RPC가 거부되면 이 promise도 거부된다(스트림 오류 처리는 turnStarted가 그대로 맡는다)
    let lastTurnStart: Promise<void> = Promise.resolve()
    let turnId: string | undefined
    let text = ''
    let effort = opts.effort
    // 기본값 복귀 시 이전 turn/start override가 남지 않도록 시작 응답의 실제 정책을 복원한다.
    let permission = ''
    let initialApprovalPolicy: unknown
    let permissionChanged = false
    const approvalOverride = () => permissionChanged ? { approvalPolicy: permission || initialApprovalPolicy } : {}
    let planning = false
    let sentCollaborationMode = 'default'
    const permissionState = () => ({ mode: planning && features.enabled.collaborationMode ? 'plan' : permission, modes: [...(initialApprovalPolicy == null ? [] : chatPermissionModes.codex), ...(features.enabled.collaborationMode ? ['plan'] : [])] })
    const questions = new Map<string | number, { cardId: string; turnId?: string; started: number; method?: string; fileItem?: string }>()
    const fileApproval = (id: string | undefined, awaitingApproval: boolean) => {
      if (id && opts.role === 'lead') queue?.push({ t: 'activity', id, activity: { type: 'fileChange', name: 'fileChange', awaitingApproval } })
    }
    // MCP 도구 제목은 이 세션에서 처음 부를 때 한 번 읽고, 이미 보낸 줄을 채운다
    let toolTitles: Promise<unknown> | undefined
    const nameTool = (id: string, server?: string, tool?: string) => {
      const fill = () => { const titles = codexToolTitles(opts.acc.id, server, tool); if (titles) queue?.push({ t: 'activity', id, activity: { type: 'mcpToolCall', name: tool!, toolTitles: titles } }) }
      toolTitles ??= logOp('codex', 'mcp tool titles', () => readCodexToolTitles((method, params) => rpc.call(method, params), opts.acc.id, session.sessionId))
        // 읽지 못했으면 다음 MCP 호출 때 다시 읽는다
        .catch(() => { toolTitles = undefined })
      void toolTitles.then(fill)
    }
    const clearQuestions = (requestId?: string | number, completedTurnId?: string) => {
      for (const [id, pending] of questions) {
        if (requestId !== undefined && id !== requestId || completedTurnId && pending.turnId !== completedTurnId) continue
        questions.delete(id)
        fileApproval(pending.fileItem, false)
        cancelPermissionRequest(pending.cardId)
        log.info('codex', `${pending.method ?? 'requestUserInput'} complete resolved duration=${Date.now() - pending.started}ms`)
      }
    }
    // Composer prediction (official thread/prediction/request): asked after a completed turn, shown only for that turn.
    let suggest: ((text: string) => void) | undefined
    let titleChanged: ((title: string | null) => void) | undefined
    let predicting: { turnId: string; started: number } | undefined
    const requestPrediction = (sourceTurnId: string) => {
      if (!features.enabled['thread/prediction/request'] || !suggest) return
      const started = Date.now()
      predicting = { turnId: sourceTurnId, started }
      log.info('codex', `thread/prediction/request start turn=${sourceTurnId}`)
      rpc.call('thread/prediction/request', { threadId: session.sessionId, sourceTurnId })
        .then(() => log.info('codex', `thread/prediction/request accepted turn=${sourceTurnId} duration=${Date.now() - started}ms`))
        .catch(e => {
          if (predicting?.turnId === sourceTurnId) predicting = undefined
          log.warn('codex', `thread/prediction/request error turn=${sourceTurnId} duration=${Date.now() - started}ms: ${String(e)}`)
        })
    }
    let unsolicited: ((stream: AsyncIterable<import('./types').AiEvent>) => void) | undefined
    let followupChanged: () => void = () => undefined
    const officialQueue = new CodexQueue({ call: (method, params) => rpc.call(method, params), threadId: () => session.sessionId,
      enabled: () => !!features.enabled['thread/queue'], idle: () => !dead && !queue && !turnId })
    officialQueue.onChange(() => followupChanged())
    let dead = false
    type Terminal = { command: string; itemId: string }
    let terminals = new Map<string, Terminal>()
    const outputs = new Map<string, { text: string; truncated?: boolean; missing?: boolean }>()
    const outputLimit = 32768
    const appendOutput = (id: string, delta: string) => {
      const output = outputs.get(id)
      if (!output) return
      if (output.text.length + delta.length > outputLimit) output.truncated = true
      output.text = (output.text + delta.slice(-outputLimit)).slice(-outputLimit)
    }
    let terminalsChanged = () => {}
    let pendingList: Set<string> | undefined
    const activeCommands = new Set<string>()
    const readTerminals = async () => {
      const method = 'thread/backgroundTerminals/list'
      if (dead || !features.enabled[method]) return
      const started = Date.now()
      // 새 목록이 이전 요청을 대체한다. 응답 중 끝난 명령과 다음 턴에서 시작한 명령은 제외한다.
      const excluded = pendingList = new Set(activeCommands)
      const next = new Map<string, Terminal>()
      let cursor: string | undefined
      log.info('codex', `${method} start thread=${session.sessionId}`)
      try {
        do {
          const page = await rpc.call(method, { threadId: session.sessionId, ...(cursor ? { cursor } : {}) })
          if (pendingList !== excluded) return
          if (!Array.isArray(page?.data) || (page.nextCursor != null && typeof page.nextCursor !== 'string')) throw new Error()
          for (const item of page.data) {
            if (typeof item?.processId !== 'string' || typeof item.command !== 'string') throw new Error()
            next.set(item.processId, { command: item.command, itemId: typeof item.itemId === 'string' ? item.itemId : '' })
          }
          cursor = page.nextCursor
        } while (cursor)
        for (const id of excluded) next.delete(id)
        log.info('codex', `${method} complete count=${next.size} duration=${Date.now() - started}ms`)
      } catch {
        if (pendingList !== excluded) return
        next.clear()
        log.warn('codex', `${method} error duration=${Date.now() - started}ms`)
      }
      pendingList = undefined
      for (const [pid, terminal] of terminals) {
        if (next.get(pid)?.itemId !== terminal.itemId) outputs.delete(terminal.itemId)
      }
      for (const { itemId } of next.values()) {
        if (itemId && !outputs.has(itemId)) outputs.set(itemId, { text: '', missing: true })
      }
      terminals = next
      terminalsChanged()
    }
    const clearTerminals = () => {
      pendingList = undefined
      activeCommands.clear()
      outputs.clear()
      if (terminals.size) {
        terminals.clear()
        terminalsChanged()
      }
    }
    let cancelRequested = false
    let completedTurn: { queue: EventQueue; id: string } | undefined
    let reasoned = false
    let forking = false
    const forkedThreads = new Set<string>()
    const acknowledgedInterrupts = new Set<string>()
    let queueTurnObserved = false
    let manualCompaction = false
    // 중지 응답 뒤에는 이전 턴의 cancelRequested가 남아 있어도 유휴 스레드에서 queue/start를 쓸 수 있다.
    const canSendNow = () => !dead && !manualCompaction &&
      (queue ? !cancelRequested && !!turnId && features.enabled['turn/steer'] : !turnId)
    const interrupt = async (target = turnId) => {
      if (!target) return
      // 공식 대조(2026-12-15): app-server 0.172.0 turn_processor.rs:1602·bespoke_event_handling.rs:1645 — 대상 턴 종료 뒤 turn/interrupt에 응답한다.
      await logOp('codex', 'turn/interrupt', () => rpc.call('turn/interrupt', { threadId: session.sessionId, turnId: target }))
      if (turnId !== target) return
      acknowledgedInterrupts.add(target)
      queue?.push({ t: 'done', text })
      queue?.end(); queue = undefined; turnId = undefined
      queueTurnObserved = true
      officialQueue.setPaused(true)
    }
    const followupTurn = (current: EventQueue | undefined) => {
      if (!dead && !cancelRequested && !queue && completedTurn && (!current || current === completedTurn.queue)) {
        throw new CodexFollowupTurnEnded()
      }
      if (dead || cancelRequested || !queue || queue !== current || !turnId) throw new Error(t('ai:codexIdle'))
      return turnId
    }
    let ideContext = additionalIdeContext()
    let hasModeContext = false
    const steer = async (current: EventQueue | undefined, target: string, clientUserMessageId: string, input: unknown[], leadNote?: LeadInput['leadNote']) => {
      let confirm: (() => void) | undefined
      const note = features.enabled.additionalContext && leadNote
        ? await leadNote(delivered => { confirm = delivered }) : undefined
      const params = { threadId: session.sessionId, expectedTurnId: target, clientUserMessageId, input,
        // additionalContext는 전체를 교체한다. IDE 문맥을 유지하고 다음 입력에서 일회성 안내를 뺀다.
        ...(note || hasModeContext ? { additionalContext: note
          ? { ...ideContext, hanul_mode: { kind: 'application', value: note } } : ideContext } : {})
      }
      try { await logOp('codex', 'turn/steer', () => rpc.call('turn/steer', params)) }
      catch (e) {
        // codex-cli 0.172.0 turn_steer_inner returns this invalid request for input it did not submit.
        // An expected-turn mismatch reports another active turn, so it cannot authorize a new turn.
        if (e instanceof Error && (e as Error & { code?: number }).code === -32600 && e.message === 'no active turn to steer'
          && !dead && !cancelRequested && !queue && completedTurn?.queue === current && completedTurn?.id === target) {
          throw new CodexFollowupTurnEnded({ cause: e })
        }
        throw e
      }
      hasModeContext = !!note
      confirm?.()
      log.info('codex', `steered running turn ${clientUserMessageId}`)
    }
    let settings: ProgramSettings | undefined
    const session: Session & ProgramSettingsSession & ActiveInputSession = {
      remoteControl: remote,
      // 진단 로그용: 재연결로 rpc가 바뀌어도 지금 프로세스 번호를 읽는다
      get pid() { return rpc.child?.pid },
      onRemoteControl(h) { remoteChanged = h },
      async readSettings() { return settings = codexSettings(await rpc.call('config/read', { includeLayers: true })) },
      async writeSettings(key, value) {
        await rpc.call('config/value/write', { keyPath: key === 'model' ? 'model' : 'model_reasoning_effort', value: value === 'default' ? null : value, mergeStrategy: 'replace' })
      },
      followupModes() { return followUpModes.filter(mode => features.enabled[(mode === 'queue' ? 'thread/queue' : `turn/${mode}`) as FeatureName]) },
      followups() { return { ...officialQueue.snapshot(), canSendNow: canSendNow() } },
      async sendNow(id, leadNote) {
        if (!canSendNow()) return
        await officialQueue.sendNow(id, item => steer(queue, followupTurn(queue), item.clientUserMessageId, item.input, leadNote))
      },
      onTitle(h) { titleChanged = h },
      onFollowups(h) {
        followupChanged = h
        void (async () => {
          // 공식 대조(2026-12-15): Codex webview.asar 448563.52dbe3f1e8.js:51 — 서버 대기 목록은 마지막 턴이 interrupted일 때 일시정지로 표시한다.
          if (opts.resumeId && features.enabled['thread/queue'] && !queueTurnObserved) {
            try {
              const page = await rpc.call('thread/turns/list', { threadId: session.sessionId, sortDirection: 'desc', limit: 1, itemsView: 'notLoaded' })
              if (!dead && !queueTurnObserved) officialQueue.setPaused(page.data?.[0]?.status === 'interrupted')
            } catch (e) { log.warn('codex-queue', `read last turn status: ${String(e)}`) }
          }
          await officialQueue.refresh()
        })().catch(e => log.warn('codex-queue', String(e)))
      },
      onUnsolicited(h) {
        unsolicited = h
        for (const stream of resumedStreams.splice(0)) h(stream.read())
      },
      subagents() { return new Map([...subagents].map(([id, agent]) => [id, agent.state])) },
      onSubagents(h) { subagentsChanged = h },
      backgroundTexts: () => [...terminals.values()].map(item => item.command),
      backgroundIds: () => [...terminals.values()].map(item => item.itemId),
      async backgroundOutput(id) {
        const output = outputs.get(id)
        if (output) return { ...output, text: stripVTControlCharacters(output.text) }
      },
      onBackgroundChanged(h) { terminalsChanged = h },
      queueFollowup: (prompt, images) => officialQueue.add(prompt, images),
      deleteFollowup: (id, edit) => officialQueue.delete(id, edit),
      resumeFollowups: () => officialQueue.resume(),
      async interruptFollowup() {
        if (!features.enabled['turn/interrupt']) return false
        const current = queue
        await turnStarted
        const target = followupTurn(current)
        await interrupt(target)
        return true
      },
      async enqueue(prompt, options?: LeadInput) {
        const current = queue
        await turnStarted
        const target = followupTurn(current)
        const slash = codexSlash(prompt)
        if (slash) throw new Error(t('ai:commandWait', { name: slash.name }))
        // clientUserMessageId: 공식 기록(thread/read)의 userMessage.clientId로 남고, 화면은 item/started의 항목 id로 그린다
        const clientUserMessageId = options?.userMessageId ?? randomUUID()
        await steer(current, target, clientUserMessageId, codexInput(prompt, options?.images), options?.leadNote)
      },
      sessionId: opts.resumeId ?? '',
      get ideContextAvailable() { return features.enabled.additionalContext === true },
      onPermission(h) { handler = h },
      onHistoryChanged(h) { historyChanged = h },
      async readPermissionMode() { return permissionState() },
      async setPermissionMode(mode) {
        if (!permissionState().modes.includes(mode)) throw new Error(t('ai:permissionMode'))
        log.info('codex', `permission mode ${permission || 'default'} -> ${mode || 'default'} (from next turn)`)
        planning = mode === 'plan'; session.permissionModeFromEvent = planning
        if (!planning) { permission = mode; permissionChanged = true }
        return permissionState()
      },
      onPromptSuggestion(h) { suggest = h },
      async *send(prompt, sendOpts) {
        if (queue) throw new Error(t('ai:replying'))
        if (dead) { yield aiError('Codex process exited'); return }
        predicting = undefined
        const current = new EventQueue(); queue = current; completedTurn = undefined; turnId = undefined; text = ''; cancelRequested = false; itemId = undefined; reasoned = false
        let resolveStart!: () => void, rejectStart!: (error: unknown) => void
        lastTurnStart = new Promise<void>((resolve, reject) => { resolveStart = resolve; rejectStart = reject })
        void lastTurnStart.catch(() => undefined)
        turnStarted = lastTurnStart.catch(() => undefined)
        const slash = opts.role === 'lead' ? codexSlash(prompt) : undefined
        if (slash) {
          const startedAt = Date.now()
          log.info('codex', `/${slash.name} ${slash.method} start`)
          try {
            if (!codexCommandAvailable(slash.method, features.shapes.methods)) { resolveStart(); current.push({ t: 'notice', kind: 'command/unavailable', label: `/${slash.name}`, text: t('ai:commandUnavailable', { name: slash.name }) }); current.push({ t: 'done', text: '' }); current.end() }
            else if (slash.args && slash.name !== 'review') { resolveStart(); current.push(aiError(t('ai:commandArgs', { name: slash.name }))); current.end() }
            else if (slash.name === 'mcp') { resolveStart(); current.push({ t: 'notice', kind: 'mcp/open', label: 'MCP', text: '' }); current.push({ t: 'done', text: '' }); current.end() }
            else {
              const params: Record<string, unknown> = { threadId: session.sessionId }
              if (slash.name === 'review') params.target = slash.args ? { type: 'custom', instructions: slash.args } : { type: 'uncommittedChanges' }
              forking = slash.name === 'fork'
              const result = await rpc.call(slash.method, params)
              resolveStart()
              if (slash.name === 'fork') {
                forkedThreads.add(result.thread.id)
                current.push({ t: 'notice', kind: 'thread/fork', label: t('ai:fork'), text: '', detail: JSON.stringify(result.thread) })
                current.push({ t: 'done', text: '' }); current.end()
              } else if (result.turn?.id) turnId = result.turn.id
            }
            log.info('codex', `/${slash.name} ${slash.method} done duration=${Date.now() - startedAt}ms`)
          } catch (e) {
            log.error('codex', `/${slash.name} ${slash.method} error duration=${Date.now() - startedAt}ms: ${String(e)}`)
            rejectStart(e); current.push(aiError(String(e)))
            current.end()
            if (queue === current) queue = undefined
          } finally { forking = false }
          try { yield* current.read() }
          finally { if (queue === current) queue = undefined }
          return
        }
        if (sendOpts?.note) {
          const started = Date.now()
          log.info('codex', 'thread/inject_items start')
          try {
            await rpc.call('thread/inject_items', { threadId: session.sessionId, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: sendOpts.note }] }] })
            log.info('codex', `thread/inject_items complete duration=${Date.now() - started}ms`)
          } catch (e) {
            log.warn('codex', `codex feature thread/inject_items off: ${String(e)} duration=${Date.now() - started}ms (this turn)`)
            rejectStart(e)
            queue = undefined
            yield aiError(errMsg(e))
            return
          }
        }
        if (sendOpts?.effort !== undefined) effort = sendOpts.effort
        timing = turnTiming.getStore()
        // turn/start.model overrides the model for this turn and the following ones. 'default' = the catalog default model.
        const model = opts.role === 'lead' && settings ? (settings.model === 'default' ? adapter.defaultModel(opts.acc) : settings.model) : !sendOpts?.model ? undefined : sendOpts.model !== 'default' ? sendOpts.model
          : adapter.defaultModel(opts.acc)
        if (opts.role === 'lead' && settings) effort = settings.effort
        if (model) log.info('codex', `turn model ${model}`)
        const clientUserMessageId = sendOpts?.userMessageId ?? randomUUID()
        log.info('codex', `turn/start ${clientUserMessageId}`)
        const params: Record<string, any> = { threadId: session.sessionId, clientUserMessageId, input: codexInput(prompt, sendOpts?.images), ...(model ? { model } : {}), ...approvalOverride(), ...(opts.role === 'lead' && settings ? { effort: effort === 'default' ? null : effort } : effort && effort !== 'default' ? { effort } : {}), summary: 'auto' }
        if (opts.role === 'lead' && !sendOpts?.synthetic && features.enabled.additionalContext) params.additionalContext = additionalIdeContext(sendOpts?.ideContext)
        if (features.enabled.collaborationMode && (planning || sentCollaborationMode !== 'default')) {
          let selected = model ?? adapter.defaultModel(opts.acc)
          if (!selected) {
            try { selected = codexSettings(await rpc.call('config/read', { includeLayers: true })).model; if (selected === 'default') selected = undefined } catch { /* Missing model disables only plan mode. */ }
          }
          if (selected) params.collaborationMode = { mode: planning ? 'plan' : 'default', settings: { model: selected, reasoning_effort: effort && effort !== 'default' ? effort : null, developer_instructions: null } }
          else { off('collaborationMode', 'no runtime model available'); planning = false; session.permissionModeFromEvent = false }
        }
        const started = rpc.call('turn/start', params)
        if (params.collaborationMode) sentCollaborationMode = params.collaborationMode.mode
        void started.then(() => {
          if (params.additionalContext) {
            ideContext = params.additionalContext
            hasModeContext = false
          }
          resolveStart()
        }, rejectStart)
        turnStarted = started.then(async r => {
          if (queue !== current) return
          turnId = r.turn?.id
          if (cancelRequested) await interrupt()
          else followupChanged()
        })
          .catch(e => { current.push(aiError(String(e))); current.end(); if (queue === current) queue = undefined })
        yield* current.read()
      },
      alive() { return !dead },
      loginChanged() { return !rpc.proxy && adapter.queries.logins.get(loginKey) !== openedLogin },
      async cancel() {
        const current = queue
        cancelRequested = true; clearQuestions()
        try { await interrupt() }
        catch (error) {
          if (queue === current) cancelRequested = false
          throw error
        }
      },
      /** 가장 최근 send의 turn/start 응답을 기다린다. 응답이 거부되면 거부된다 */
      waitForTurnStart() { return lastTurnStart },
      async close() { dead = true; clearTerminals(); remote.close(); officialQueue.close(); clearQuestions(); await rpc.close() }
    }
    rpc.failed = message => {
      clearQuestions(); dead = true; clearTerminals()
      const interrupted = [...subagents].flatMap(([id, agent]) => {
        if (agent.state !== 'started') return []
        agent.state = 'interrupted'
        return [{ t: 'subagent' as const, id, ...agent }]
      })
      subagentEvents(interrupted)
      queue?.push(aiError(message)); queue?.end(); queue = undefined
    }
    rpc.receive = m => {
      if (queue) timing?.mark('first-event')
      const p = m.params ?? {}
      if (m.id !== undefined) {
        if (m.method === 'item/tool/requestUserInput' && features.enabled['item/tool/requestUserInput']) {
          if (dead || cancelRequested) { if (!dead) rpc.write({ id: m.id, result: { answers: {} } }); return }
          if (!Array.isArray(p.questions) || !p.questions.every((q: any) => typeof q?.id === 'string' && typeof q.question === 'string' && typeof q.header === 'string' && (q.options == null || Array.isArray(q.options) && q.options.every((o: any) => typeof o?.label === 'string' && (o.description === undefined || typeof o.description === 'string'))) && ['isOther', 'isSecret', 'multiSelect'].every(k => q[k] === undefined || typeof q[k] === 'boolean'))) {
            off('item/tool/requestUserInput', 'request shape changed')
            rpc.write({ id: m.id, result: { answers: {} } })
          } else {
            const started = Date.now()
            log.info('codex', 'requestUserInput start')
            const cardId = randomUUID()
            questions.set(m.id, { cardId, turnId: p.turnId, started })
            void Promise.resolve().then(() => questions.has(m.id) ? handler({ id: cardId, provider: 'codex', accountId: opts.acc.id, sessionId: session.sessionId, accountName: opts.acc.name, kind: 'other', tool: m.method, detail: '', raw: p, card: { type: 'question', questions: p.questions } }) : 'deny' as const).catch(e => { log.warn('codex', `requestUserInput error duration=${Date.now() - started}ms: ${String(e)}`); return 'deny' as const }).then(answer => {
              if (!questions.delete(m.id)) return
              const answers = typeof answer === 'object' && answer.decision === 'allow' ? Object.fromEntries(p.questions.map((q: any) => [q.id, { answers: answer.answers?.[q.id] ?? [] }])) : {}
              rpc.write({ id: m.id, result: { answers } })
              log.info('codex', `requestUserInput complete duration=${Date.now() - started}ms`)
            })
          }
        } else if (m.method === 'mcpServer/elicitation/request') {
          // 공식 McpServerElicitationRequestParams → AI가 준 schema·URL로 카드. 답은 McpServerElicitationRequestResponse(action + content)
          const started = Date.now()
          const server = typeof p.serverName === 'string' ? p.serverName : 'unknown'
          log.info('codex', `elicitation ${server} start`)
          const card = elicitationCard({ serverName: p.serverName, message: p.message, mode: p.mode, url: p.url, schema: p.requestedSchema })
          if (!card || dead || cancelRequested) {
            if (!card) log.warn('codex', `elicitation ${server} shape not supported, declined`)
            rpc.write({ id: m.id, result: { action: 'decline', content: null } }); return
          }
          const cardId = randomUUID()
          questions.set(m.id, { cardId, turnId: typeof p.turnId === 'string' ? p.turnId : undefined, started, method: 'elicitation' })
          void Promise.resolve().then(() => questions.has(m.id) ? handler({ id: cardId, provider: 'codex', accountId: opts.acc.id, accountName: opts.acc.name, accountHome: opts.acc.home, sessionId: session.sessionId,
            kind: 'mcp', tool: `${card.serverName}/${m.method}`, detail: card.message, raw: { serverName: card.serverName, mode: card.mode, url: card.url, cwd: opts.cwd }, card }) : 'deny' as const)
            .catch(e => { log.warn('codex', `elicitation ${server} error duration=${Date.now() - started}ms: ${String(e)}`); return 'deny' as const }).then(answer => {
              if (!questions.delete(m.id)) return
              const accept = typeof answer === 'object' ? answer.decision === 'allow' : answer !== 'deny'
              rpc.write({ id: m.id, result: { action: accept ? 'accept' : 'decline', content: accept && typeof answer === 'object' && answer.content ? answer.content : null } })
              log.info('codex', `elicitation ${server} complete ${accept ? 'accept' : 'decline'} duration=${Date.now() - started}ms`)
            })
        } else if (/requestApproval|execCommandApproval|applyPatchApproval/.test(m.method)) {
          const raw = { ...p }
          for (const [key, value] of Object.entries(approvalItems.get(p.itemId) ?? {})) {
            if (raw[key] == null && value != null) raw[key] = value
          }
          const server = raw.serverName ?? raw.server
          const permission = { id: randomUUID(), provider: 'codex' as const, accountId: opts.acc.id, accountName: opts.acc.name, accountHome: opts.acc.home, canAlwaysAllow: !!p.proposedExecpolicyAmendment && (!p.availableDecisions || p.availableDecisions.some((d: any) => d?.acceptWithExecpolicyAmendment)), sessionId: session.sessionId,
            kind: /command|execCommand/i.test(m.method) ? 'command' as const : /file|patch/i.test(m.method) ? 'file' as const : server || /mcp/i.test(m.method) ? 'mcp' as const : 'other' as const,
            tool: server ? `${server}/${raw.tool ?? raw.toolName ?? m.method}` : m.method,
            detail: typeof raw.command === 'string' ? raw.command : JSON.stringify(raw.command ?? raw.changes ?? raw.fileChanges ?? raw.permissions ?? raw),
            raw, cwd: typeof raw.cwd === 'string' ? raw.cwd : opts.cwd }
          // 하위 에이전트의 파일은 이 대화에 활동 줄이 없다
          const fileItem = m.method === 'item/fileChange/requestApproval' && (!p.threadId || p.threadId === session.sessionId) && approvalItems.has(p.itemId) ? p.itemId : undefined
          questions.set(m.id, { cardId: permission.id, turnId: p.turnId, started: Date.now(), method: m.method, fileItem })
          fileApproval(fileItem, true)
          void Promise.resolve().then(() => questions.has(m.id) ? handler(permission) : 'deny' as const)
            .catch(e => { log.warn('codex', `approval ${permission.id} handler failed: ${String(e)}`); return 'deny' as const }).then(answer => {
            if (!questions.delete(m.id)) return
            fileApproval(fileItem, false)
            const allow = typeof answer === 'object' ? answer.decision === 'allow' : answer !== 'deny'
            const result = /permissions\/requestApproval/.test(m.method)
              ? { permissions: allow ? p.permissions : {}, scope: 'turn' }
                : /^(execCommandApproval|applyPatchApproval)$/.test(m.method) ? { decision: allow ? 'approved' : 'abort' }
                  : { decision: answer === 'always' && p.proposedExecpolicyAmendment ? { acceptWithExecpolicyAmendment: { execpolicy_amendment: p.proposedExecpolicyAmendment } } : allow ? 'accept' : 'decline' }
            rpc.write({ id: m.id, result })
          })
        } else { log.debug('codex', `unknown request ${m.method}`); rpc.write({ id: m.id, error: { code: -32601, message: 'Unsupported request' } }) }
        return
      }
      if (m.method === 'serverRequest/resolved') { clearQuestions(p.requestId); return }
      if (!rpc.proxy && !forking && m.method === 'thread/started' && p.thread?.id && !forkedThreads.has(p.thread.id) && typeof p.thread.source === 'string' && (!p.thread.cwd || p.thread.cwd === opts.cwd)) session.sessionId = p.thread.id
      // App-server sends command, file and MCP details on the item as well as on the approval request.
      if (m.method === 'item/started' && typeof p.item?.id === 'string') {
        const { id, type, command, cwd, commandActions, changes, server, tool, arguments: args } = p.item
        if (type === 'commandExecution') approvalItems.set(id, { command, cwd, commandActions })
        if (type === 'fileChange') approvalItems.set(id, { changes })
        if (type === 'mcpToolCall') approvalItems.set(id, { server, tool, arguments: args })
      }
      const approvalItem = approvalItems.get(p.itemId ?? p.item?.id)
      if (m.method === 'item/completed') approvalItems.delete(p.item?.id)
      if (m.method === 'item/fileChange/patchUpdated' && approvalItem && Array.isArray(p.changes)) approvalItem.changes = p.changes
      // app-server also emits child-thread turns. Route their approvals above, but only this thread completes its queue.
      if (p.threadId && p.threadId !== session.sessionId) {
        if (m.method === 'turn/started' || m.method === 'turn/completed') subagentEvents(codexSubagentTurn(p.threadId, p.turn, subagents))
        return
      }
      switch (m.method) {
        case 'item/commandExecution/outputDelta':
          if (typeof p.itemId === 'string' && typeof p.delta === 'string') {
            appendOutput(p.itemId, p.delta)
            if ((!turnId || !p.turnId || turnId === p.turnId) && ![...terminals.values()].some(item => item.itemId === p.itemId)) queue?.push({ t: 'toolOutput', id: p.itemId, text: p.delta.slice(-20000), append: true })
          }
          break
        case 'turn/diff/updated':
          if ((!turnId || p.turnId === turnId) && typeof p.diff === 'string') queue?.push({ t: 'diff', text: p.diff.slice(0, 20000) })
          break
        case 'item/fileChange/patchUpdated':
          if (opts.role === 'lead' && (!turnId || p.turnId === turnId) && approvalItem && Array.isArray(p.changes)) {
            const activity = codexActivityWithDiffs({ type: 'fileChange', status: 'inProgress', changes: p.changes })
            if (activity) queue?.push({ t: 'activity', id: p.itemId, activity })
          }
          break
        case 'turn/plan/updated':
          if ((!turnId || p.turnId === turnId) && Array.isArray(p.plan)) queue?.push({ t: 'todos', items: p.plan.filter((v: any) => typeof v?.step === 'string' && typeof v.status === 'string').map((v: any) => ({ text: v.step, status: v.status })), ...(typeof p.explanation === 'string' ? { explanation: p.explanation } : {}) })
          break
        case 'thread/queue/changed':
          // 공식 대조(2026-12-15): webview.asar 448563.52dbe3f1e8.js:51·app-server queue/service.rs:588 — 변경 알림은 목록만 갱신하고 자동 시작은 서버가 한다.
          void officialQueue.refresh().catch(e => log.warn('codex-queue', String(e)))
          break
        case 'turn/started':
          queueTurnObserved = true
          completedTurn = undefined
          // 공식 대조(2026-12-15): app-server thread_queue.rs:516 — 닫힌 스레드를 이어 열면 서버가 저장된 예약 턴을 시작할 수 있다.
          if (!queue && (unsolicited || opts.resumeId && features.enabled['thread/queue'])) {
            queue = new EventQueue(); text = ''; cancelRequested = false; itemId = undefined; reasoned = false
            if (unsolicited) unsolicited(queue.read())
            else resumedStreams.push(queue)
          }
          turnId = p.turn?.id
          officialQueue.setPaused(false)
          followupChanged()
          break
        // 생각 요약(제목·문장)을 흘려 보낸다. 요약이 없을 때만 생각 원문을 쓴다
        case 'item/reasoning/summaryPartAdded': if (reasoned) queue?.push({ t: 'thinking', delta: '', section: true }); break
        case 'item/reasoning/summaryTextDelta': if (p.delta) { reasoned = true; queue?.push({ t: 'thinking', delta: p.delta }) } break
        case 'item/reasoning/textDelta': if (p.delta && !reasoned) queue?.push({ t: 'thinking', delta: p.delta }); break
        case 'item/plan/delta':
          if (opts.role === 'lead' && typeof p.itemId === 'string' && typeof p.delta === 'string')
            queue?.push({ t: 'text', id: p.itemId, delta: p.delta })
          break
        case 'item/agentMessage/delta': {
          const delta = (itemId && itemId !== p.itemId && text ? '\n' : '') + p.delta
          itemId = p.itemId; text += delta
          if (typeof p.itemId === 'string' && p.delta) queue?.push({ t: 'text', id: p.itemId, delta: p.delta })
          break
        }
        case 'item/started':
        case 'item/completed': {
          const wasBackground = terminals.has(p.item?.processId)
          if (!dead && features.enabled['thread/backgroundTerminals/list'] && p.threadId === session.sessionId &&
              p.item?.type === 'commandExecution' && typeof p.item.id === 'string') {
            if (m.method === 'item/completed') outputs.delete(p.item.id)
            else outputs.set(p.item.id, { text: '' })
          }
          if (p.threadId === session.sessionId && p.item?.type === 'commandExecution' && typeof p.item.processId === 'string') {
            const id = p.item.processId
            if (m.method === 'item/completed') {
              activeCommands.delete(id)
              pendingList?.add(id)
              if (terminals.delete(id)) {
                log.info('codex', `background command ended count=${terminals.size}`)
                terminalsChanged()
              }
            } else if (queue || turnId) {
              activeCommands.add(id)
              pendingList?.add(id)
            }
          }
          if (p.item?.type === 'contextCompaction' && p.item.source === 'manual') {
            manualCompaction = m.method === 'item/started'
            followupChanged()
          }
          if (m.method === 'item/completed' && p.item?.type === 'contextCompaction') {
            queue?.push({ t: 'notice', kind: 'thread/compacted', label: t('ai:compact'), text: '' })
            try { historyChanged() } catch (e) { log.warn('codex', `history changed handler: ${String(e)}`) }
          }
          const activity = codexActivityWithDiffs(p.item, p.item?.changes ?? approvalItem?.changes)
          if (opts.role === 'lead' && typeof p.item?.id === 'string') {
            if (activity) queue?.push({ t: 'activity', id: p.item.id, activity: activity.type === 'commandExecution' && m.method === 'item/started' && typeof p.startedAtMs === 'number'
              ? { ...activity, startedAtMs: p.startedAtMs }
              : activity.type === 'contextCompaction' ? { ...activity, status: m.method === 'item/started' ? 'inProgress' : 'completed' } : activity })
            if (activity?.type === 'mcpToolCall' && !activity.displayTitle && m.method === 'item/started') nameTool(p.item.id, activity.server, activity.name)
            if (m.method === 'item/started' && (p.item.type === 'agentMessage' || p.item.type === 'plan'))
              queue?.push({ t: 'text', id: p.item.id, delta: '', ...(typeof p.item.phase === 'string' ? { phase: p.item.phase } : {}) })
          }
          // 공식 대조(2026-12-15): app-server thread_queue.rs:473 — 큐에서 시작한 글도 item/started의 userMessage 및 clientId로 본문에 들어온다.
          if (m.method === 'item/started' && p.item?.type === 'userMessage' && typeof p.item.id === 'string') {
            const content: any[] = Array.isArray(p.item.content) ? p.item.content : []
            const images = content.filter(c => c?.type === 'localImage' && typeof c.path === 'string').map(c => String(c.path))
            queue?.push({ t: 'user', id: p.item.id, ...(typeof p.item.clientId === 'string' ? { clientId: p.item.clientId } : {}),
              text: content.filter(c => c?.type === 'text').map(c => String(c.text ?? '')).join('\n'), ...(images.length ? { images } : {}) })
          }
          if (m.method === 'item/completed' && p.item?.type === 'plan' && (opts.role === 'lead' || features.enabled.collaborationMode)) {
            if (typeof p.item.id === 'string' && typeof p.item.text === 'string') {
              text += (text ? '\n' : '') + p.item.text
              queue?.push({ t: 'reply', id: p.item.id, text: p.item.text })
            } else off('collaborationMode', 'completed plan shape changed')
          }
          if (m.method === 'item/completed' && p.item?.type === 'agentMessage' && typeof p.item.id === 'string') {
            const reply = codexAssistantText(p.item)
            if (reply !== undefined) queue?.push({ t: 'reply', id: p.item.id, text: reply, ...(typeof p.item.phase === 'string' ? { phase: p.item.phase } : {}) })
          }
          if (m.method === 'item/completed' && p.item?.type === 'fileChange') {
            if (p.item.status === 'completed') for (const f of fileChangeList(p.item.changes ?? approvalItem?.changes)) queue?.push({ t: 'file', ...f })
          }
          if (!wasBackground && m.method === 'item/completed' && p.item?.type === 'commandExecution' && typeof p.item.id === 'string' && typeof p.item.aggregatedOutput === 'string') queue?.push({ t: 'toolOutput', id: p.item.id, text: p.item.aggregatedOutput.slice(-20000) })
          subagentEvents(codexSubagentEvents(p.item, subagents, seenSubagents))
          if (activity && activity.type !== 'subAgentActivity' && activity.type !== 'contextCompaction' && activity.type !== 'functionCallOutput') queue?.push({ t: 'tool',
            ...(typeof p.item?.id === 'string' ? { id: p.item.id } : {}), name: (opts.role === 'worker' ? p.item?.command : undefined) ?? p.item?.tool ?? p.item?.type ?? t('ai:task'), server: p.item?.server,
            phase: m.method === 'item/started' ? 'start' : 'end', ok: p.item?.status !== 'failed' })
          break
        }
        // 공식 기록이 바뀜(압축·되돌리기): 턴과 상관없이 다시 읽게 알린다
        case 'thread/compacted':
          queue?.push({ t: 'notice', kind: m.method, label: t('ai:compact'), text: '' })
        // falls through: 기록을 다시 읽는다
        case 'thread/reverted':
          log.info('codex', `${m.method} ${session.sessionId}`)
          try { historyChanged() } catch (e) { log.warn('codex', `history changed handler: ${String(e)}`) }
          break
        case 'remoteControl/status/changed':
          if (rpc.proxy && remote.available) remote.update(p)
          break
        case 'account/rateLimits/updated': queue?.push({ t: 'usage', usage: codexUsage(p) }); break
        case 'thread/tokenUsage/updated': {
          if (turnId && p.turnId !== turnId) break
          const context = contextUsage(p.tokenUsage?.last?.totalTokens, p.tokenUsage?.modelContextWindow)
          if (context) queue?.push({ t: 'context', context })
          break
        }
        case 'turn/completed':
          if (p.threadId === session.sessionId) {
            activeCommands.clear()
            void readTerminals()
          }
          clearQuestions(undefined, p.turn?.id)
          if (acknowledgedInterrupts.delete(p.turn?.id)) break
          if (p.turn?.error) queue?.push(aiError(p.turn.error.message, codexErrorCode(p.turn.error.codexErrorInfo), codexBlock(p.turn.error.codexErrorInfo)))
          else {
            const elapsedMs = codexTurnElapsed(p.turn)
            queue?.push({ t: 'done', text, ...(elapsedMs !== undefined ? { elapsedMs } : {}), ...(typeof p.turn?.status === 'string' ? { turnStatus: p.turn.status } : {}) })
          }
          completedTurn = queue && p.turn?.status === 'completed' && !p.turn.error && typeof p.turn.id === 'string' && (!turnId || p.turn.id === turnId)
            ? { queue, id: p.turn.id } : undefined
          queue?.end(); queue = undefined; turnId = undefined
          queueTurnObserved = true
          manualCompaction = false
          officialQueue.setPaused(p.turn?.status === 'interrupted')
          if (!p.turn?.error && !cancelRequested && typeof p.turn?.id === 'string' && p.turn.status !== 'interrupted' && p.turn.status !== 'failed') requestPrediction(p.turn.id)
          break
        case 'thread/name/updated':
          if (p.threadId !== session.sessionId) break
          log.info('codex', `thread/name/updated ${p.threadId}`)
          titleChanged?.(typeof p.threadName === 'string' ? p.threadName : null)
          break
        case 'thread/prediction/updated': {
          if (p.threadId !== session.sessionId || !predicting || p.sourceTurnId !== predicting.turnId) break
          const duration = Date.now() - predicting.started
          predicting = undefined
          const predicted = p.result?.type === 'completed' && typeof p.result.text === 'string' ? p.result.text.trim() : ''
          log.info('codex', `thread/prediction complete turn=${p.sourceTurnId} result=${p.result?.type ?? 'unknown'} text=${predicted ? 'yes' : 'none'} duration=${duration}ms`)
          if (predicted && !queue) suggest?.(predicted)
          break
        }
        case 'warning': if (typeof p.message === 'string') queue?.push({ t: 'notice', kind: m.method, label: t('ai:warning'), text: p.message }); break
        case 'configWarning': if (typeof p.summary === 'string') queue?.push({ t: 'notice', kind: m.method, label: t('ai:settingsWarning'), text: p.summary, ...(officialFields(p, ['details', 'path']) ? { detail: officialFields(p, ['details', 'path']) } : {}) }); break
        case 'model/rerouted': if (typeof p.fromModel === 'string' && typeof p.toModel === 'string') queue?.push({ t: 'notice', kind: m.method, label: t('ai:modelChanged'), text: `${p.fromModel} → ${p.toModel}`, ...(typeof p.reason === 'string' ? { detail: p.reason } : {}) }); break
        case 'error':
          if (p.willRetry === true && typeof p.error?.message === 'string') queue?.push({ t: 'notice', kind: 'error', label: t('ai:retry'), text: p.error.message, ...(typeof p.error.additionalDetails === 'string' && p.error.additionalDetails ? { detail: p.error.additionalDetails } : {}) })
          if (!p.willRetry) { clearQuestions(undefined, p.turnId ?? turnId); queue?.push(aiError(p.error?.message ?? JSON.stringify(p), codexErrorCode(p.error?.codexErrorInfo), codexBlock(p.error?.codexErrorInfo))); queue?.end(); queue = undefined }
          break
        default: log.debug('codex', `skip ${m.method}`)
      }
    }
    try {
      const experimental = features.shapes.remoteControl === true || experimentalFeatures.some(name => features.enabled[name])
      try { await rpc.init(experimental) }
      catch (e) {
        if (!experimental) throw e
        remote.available = false; features.shapes.remoteControl = false; persistCodexFeatures(features, this.featureFile)
        for (const name of experimentalFeatures) off(name, `initialize rejected experimentalApi: ${String(e)}`)
        const receive = rpc.receive, failed = rpc.failed
        rpc.failed = () => undefined
        await rpc.close()
        rpc = new Rpc(this.spawnFn, opts.acc, opts.cwd, opts.mcpServers, false, false, diagnostic)
        rpc.receive = receive; rpc.failed = failed
        await rpc.init()
      }
      rpc.unsubscribe = rpc.proxy || features.shapes.threadUnsubscribe === true
      remote.available = features.shapes.remoteControl === true && rpc.proxy
      if (features.shapes.remoteControl === true && !rpc.proxy && remote.state.status === 'disconnected') remote.state = {
        status: 'error',
        error: daemon && !daemon.ready && daemon.error
          ? t('ai:daemonFailed', { error: daemon.error })
          : t('ai:phoneUnavailable')
      }
      const r = await rpc.call(opts.resumeId ? 'thread/resume' : 'thread/start', {
        // 이어 열 때 기록은 받지 않는다(화면은 thread/turns/list로 따로 읽는다)
        ...(opts.resumeId ? { threadId: opts.resumeId, excludeTurns: true } : {}), cwd: opts.cwd,
        developerInstructions: opts.instructions,
        ...(rpc.proxy && opts.mcpServers?.length ? { config: { mcp_servers: Object.fromEntries(opts.mcpServers.map(({ name, ...server }) => [name, server])) } } : {}),
        ...(opts.model && opts.model !== 'default' ? { model: opts.model } : {})
      })
      // 설치 중 연결기가 종료돼도 공용 데몬에는 기존 스레드가 살아 있을 수 있다.
      // 첫 한울 스레드 복귀 때 기존 MCP 연결을 공용 데몬의 공식 기능으로 갱신한다.
      if (rpc.proxy && opts.resumeId && opts.mcpServers?.some(server => server.name === 'hanul')) {
        this.sharedMcpReload ??= logOp('codex', 'shared MCP reload', () => rpc.call('config/mcpServer/reload', null))
          .catch(() => { this.sharedMcpReload = undefined })
        await this.sharedMcpReload
      }
      if (remote.available) await remote.read().catch(error => log.warn('codex', `remote status error: ${String(error)}`))
      initialApprovalPolicy = r.approvalPolicy
      session.sessionId = r.thread.id
      if (opts.resumeId) void readTerminals()
      session.ready = Promise.resolve()
      return session
    } catch (e) { await rpc.close(); throw e }
  }
}
