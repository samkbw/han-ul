import { ScreenCache } from './screenCache'
import { t } from '../shared/i18n'
import { mkdtempSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Account, Session } from './adapters/types'
import type { ClaudeAdapter } from './adapters/claude'
import type { CodexAdapter } from './adapters/codex'
import { command, spawnCli, type SpawnCli } from './adapters/process'
import { log } from './log'
import { webUrl } from './browser/url'
import type { McpAction, McpAdd, McpScreen, McpServer } from '../shared/ipc-types'

export function claudeMcpStatus(raw: any): McpServer[] {
  return (raw.mcpServers ?? []).map((s: any) => ({ name: s.name, status: s.status, tools: (s.tools ?? []).map((t: any) => typeof t === 'string' ? t : t.name), error: s.error, auth: s.status === 'needs-auth' ? 'needs-auth' : undefined, enabled: s.status !== 'disabled', scope: s.scope, ...(s.source === 'plugin' ? { fromPlugin: true } : {}), ...(s.config ? { config: s.config } : {}) }))
}
export function codexMcpStatus(raw: any[], config: any): McpServer[] {
  const servers = new Map<string, McpServer>()
  for (const s of raw) servers.set(s.name, { name: s.name, status: s.runtimeStatus ?? (s.toolsError ? 'failed' : s.authStatus === 'notLoggedIn' ? 'needs-auth' : 'connected'), tools: Object.keys(s.tools ?? {}), error: s.toolsError ?? undefined, auth: s.authStatus, enabled: config[s.name]?.enabled !== false })
  for (const [name, c] of Object.entries(config) as [string, any][]) {
    if (!servers.has(name)) servers.set(name, { name, status: 'notStarted', tools: [], enabled: c.enabled !== false })
    if (c.enabled === false) servers.set(name, { ...(servers.get(name) ?? { name, tools: [] }), status: 'disabled', enabled: false })
  }
  return [...servers.values()]
}
export function mcpAddArgs(provider: Account['provider'], input: McpAdd): string[] {
  const args = ['mcp', 'add']
  if (provider === 'claude') {
    args.push('--transport', input.transport)
    if (input.scope) args.push('--scope', input.scope)
  }
  if (input.transport === 'stdio') {
    for (const env of input.env) args.push('--env', env)
    args.push(input.name, '--', input.target, ...input.args)
  } else if (provider === 'claude') args.push(input.name, input.target)
  else args.push(input.name, '--url', input.target)
  return args
}

interface Connection { call(method: string, params: any): Promise<any>; close(): Promise<void> }
interface Entry {
  statusRead: boolean
  revision: number
  connection: Connection
  screen: McpScreen
  unavailable: Set<McpAction | 'status'>
  oauth?: { receive(params: unknown): void; cancel(): void }
}
const oauthCompleted = 'mcpServer/oauthLogin/completed'
const requests = { toggle: 'config/value/write', save: 'config/batchWrite', status: 'mcpServerStatus/list', reconnect: 'config/mcpServer/reload', login: 'mcpServer/oauth/login' }
/** Codex는 공식 스키마와 JSON-RPC 코드로, 코드가 없는 Claude 제어 요청은 답 문구로 본다 */
const missing = (provider: Account['provider'], e: unknown) => provider === 'claude' && /unknown (?:method|request|command|subtype)|unsupported|unrecognized|invalid.*subtype|method not found|-32601/i.test(String(e))

export class McpSettings {
  readonly screens = new ScreenCache<McpScreen>('McpSettings')
  private entries = new Map<string, Promise<Entry>>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  constructor(private adapters: { claude: Pick<ClaudeAdapter, 'open'>; codex: Pick<CodexAdapter, 'connectMcp'> }, private openUrl: (url: string) => Promise<void>, private spawn: SpawnCli = spawnCli, private idleMs = 5 * 60_000) {}
  /** 마지막 상태·동작 요청 뒤 idleMs 동안 쓰지 않은 AI 프로세스를 닫는다(다음 요청 때 다시 연다). */
  private touch(key: string) {
    clearTimeout(this.timers.get(key))
    const timer = setTimeout(() => {
      this.timers.delete(key)
      const entry = this.entries.get(key)
      if (!entry) return
      this.entries.delete(key)
      log.info('mcp', `idle close ${key} start`)
      const start = Date.now()
      void entry.then(e => e.connection.close()).then(() => log.info('mcp', `idle close ${key} done duration=${Date.now() - start}ms`), e => log.warn('mcp', `idle close ${key} error: ${String(e)}`))
    }, this.idleMs)
    timer.unref?.()
    this.timers.set(key, timer)
  }
  private forget(key: string) { clearTimeout(this.timers.get(key)); this.timers.delete(key); this.entries.delete(key) }
  private async timed<T>(label: string, run: () => Promise<T>): Promise<T> {
    const start = Date.now(); log.info('mcp', `${label} start`)
    try { const value = await run(); log.info('mcp', `${label} done duration=${Date.now() - start}ms`); return value }
    catch (e) { log.warn('mcp', `${label} error duration=${Date.now() - start}ms: ${String(e)}`); throw e }
  }
  private cli(acc: Account, cwd: string, args: string[]) {
    const auth = args[0] === 'mcp' && (args[1] === 'login' || args[1] === 'add')
    return this.timed(`${acc.provider} CLI ${args.slice(0, 2).join(' ')}`, () => command((bin, a, account) => this.spawn(bin, a, account, cwd), acc.provider, args, acc, auth ? 180000 : 30000))
  }
  private entry(acc: Account, cwd: string): Promise<Entry> {
    const key = `${acc.id}:${cwd}`
    this.touch(key)
    let entry = this.entries.get(key)
    if (!entry) {
      entry = this.create(acc, cwd).catch(e => { this.forget(key); throw e })
      this.entries.set(key, entry)
    }
    return entry
  }
  private async create(acc: Account, cwd: string): Promise<Entry> {
    const screen: McpScreen = { servers: [], actions: [], transports: [], scopes: [] }
    let help = '', add = ''
    try { help = await this.cli(acc, cwd, ['mcp', '--help']); add = await this.cli(acc, cwd, ['mcp', 'add', '--help']) } catch { /* Unavailable CLI controls remain hidden. */ }
    for (const action of ['add', 'remove', 'login', 'logout'] as const) if (new RegExp(`^\\s*${action}(?:\\s|$)`, 'm').test(help)) screen.actions.push(action)
    if (acc.provider === 'claude') {
      screen.transports = /Transport type \(([^)]+)\)/i.exec(add)?.[1].split(',').map(v => v.trim()) ?? []
      screen.scopes = /Configuration scope \(([^)]+)\)/i.exec(add)?.[1].split(',').map(v => v.trim().replace(/^or /, '')) ?? []
      const session: Session = await this.adapters.claude.open({ acc, cwd, role: 'lead', instructions: '' })
      if (!session.mcpRequest) { await session.close(); throw new Error('MCP control unavailable') }
      screen.actions.push('reconnect', 'toggle')
      return { screen, statusRead: false, revision: 0, unavailable: new Set(), connection: { call: (subtype, params) => session.mcpRequest!({ subtype, ...params }), close: () => session.close() } }
    }
    screen.transports = [add.includes('-- <COMMAND>') ? 'stdio' : '', add.includes('--url <URL>') ? 'http' : ''].filter(Boolean)
    const dir = mkdtempSync(path.join(tmpdir(), 'hanul-mcp-schema-'))
    let schema = ''
    try { await this.cli(acc, cwd, ['app-server', 'generate-json-schema', '--out', dir]); schema = readFileSync(path.join(dir, 'ClientRequest.json'), 'utf8') }
    catch (e) { log.warn('mcp', `schema unavailable: ${String(e)}`) }
    finally { await rm(dir, { recursive: true, force: true }).catch(e => log.warn('mcp', `temp dir remove: ${String(e)}`)) }
    if (schema.includes(`"${requests.toggle}"`) && schema.includes(`"${requests.reconnect}"`)) screen.actions.push('toggle')
    if (schema.includes(`"${requests.save}"`) && schema.includes(`"${requests.reconnect}"`)) {
      screen.actions.push('save', 'uninstall')
      // 공식 확장의 MCP 설정 스키마가 지원하는 전송별 필드.
      screen.configFields = ['command', 'args', 'env', 'env_vars', 'cwd', 'url', 'http_headers', 'env_http_headers', 'bearer_token_env_var']
    }
    if (schema.includes(`"${requests.reconnect}"`)) screen.actions.push('reconnect')
    screen.actions = screen.actions.filter(a => a !== 'login')
    if (schema.includes(`"${requests.login}"`)) screen.actions.push('login')
    let entry: Entry | undefined
    const key = `${acc.id}:${cwd}`
    const connection = await this.timed('codex initialize', () => this.adapters.codex.connectMcp(acc, cwd, {
      notification: (method, params) => { if (method === oauthCompleted) entry?.oauth?.receive(params) },
      failed: () => {
        entry?.oauth?.cancel()
        const cached = this.entries.get(key)
        void cached?.then(current => { if (current === entry && this.entries.get(key) === cached) this.forget(key) }, () => undefined)
      }
    }))
    entry = { screen, statusRead: false, revision: 0, unavailable: new Set(schema.includes(`"${requests.status}"`) ? [] : ['status']), connection }
    return entry
  }
  private call(acc: Account, entry: Entry, method: string, params: any) {
    return this.timed(`${acc.provider} ${method}`, () => entry.connection.call(method, params))
  }
  private async codexLogin(entry: Entry, name: string): Promise<void> {
    if (entry.oauth) throw new Error(t('main:mcpAuthActive'))
    type Result = 'success' | 'failed' | 'closed'
    let finish!: (result: Result) => void
    const done = new Promise<Result>(resolve => { finish = resolve })
    const early: { loginId?: string; success: boolean }[] = []
    let loginId: string | undefined
    let started = false
    const complete = (result: { loginId?: string; success: boolean }) => {
      if (!loginId || result.loginId === loginId) finish(result.success ? 'success' : 'failed')
    }
    entry.oauth = {
      receive(params) {
        if (!params || typeof params !== 'object' || !('name' in params) || params.name !== name || !('success' in params) || typeof params.success !== 'boolean') return
        const result = { loginId: 'loginId' in params && typeof params.loginId === 'string' ? params.loginId : undefined, success: params.success }
        if (started) complete(result)
        else early.push(result)
      },
      cancel: () => finish('closed')
    }
    try {
      await this.timed('codex MCP OAuth', async () => {
        const response = await entry.connection.call(requests.login, { name })
        loginId = typeof response?.loginId === 'string' ? response.loginId : undefined
        started = true
        early.forEach(complete)
        const url = webUrl(response?.authorizationUrl)
        try { await this.openUrl(url) }
        catch { throw new Error(t('main:mcpAuthUrl')) }
        const result = await done
        if (result === 'closed') throw new Error(t('main:mcpAuthClosed'))
        if (result === 'failed') throw new Error(t('main:mcpAuthFailed'))
      })
    } finally { entry.oauth = undefined }
  }
  status(acc: Account, cwd: string, force = false) {
    return this.screens.read(acc, cwd, async () => {
      const view = await this.readStatus(acc, cwd)
      return { view, saved: view }
    }, { force })
  }
  private async readStatus(acc: Account, cwd: string): Promise<McpScreen> {
    const entry = await this.entry(acc, cwd)
    const revision = ++entry.revision
    let servers: McpServer[] = []
    if (entry.unavailable.has('status')) return { ...entry.screen, servers: [], actions: [] }
    try {
      if (acc.provider === 'claude') servers = claudeMcpStatus(await this.call(acc, entry, 'mcp_status', {}))
      else {
        const data: any[] = []; let cursor: string | undefined
        do { const page = await this.call(acc, entry, requests.status, { ...(cursor ? { cursor } : {}) }); data.push(...page.data); cursor = page.nextCursor ?? undefined } while (cursor)
        const config = await this.call(acc, entry, 'config/read', { includeLayers: true })
        const configured = config.config?.mcp_servers ?? {}
        servers = codexMcpStatus(data, configured)
        for (const server of servers) {
          const runtime = data.find(s => s.name === server.name)
          if (runtime?.pluginId) { server.plugin = runtime.pluginId; server.fromPlugin = true }
          if (configured[server.name]) {
            server.config = configured[server.name]
            server.editable = !config.layers?.some((l: any) => l.name?.type === 'project' && !l.disabledReason && l.config?.mcp_servers?.[server.name])
          }
        }
      }
    } catch (e) {
      if (!missing(acc.provider, e)) throw e
      log.warn('mcp', `${acc.provider} status unavailable`)
      entry.unavailable.add('status'); entry.screen.actions = []; servers = []
    }
    if (revision === entry.revision) {
      entry.screen.servers = servers
      entry.statusRead = true
    }
    return { ...entry.screen, servers, actions: entry.screen.actions.filter(a => !entry.unavailable.has(a)) }
  }
  async action(acc: Account, cwd: string, action: McpAction, name: string, value?: boolean | McpAdd) {
    await this.apply(acc, cwd, action, name, value)
    return this.status(acc, cwd, true)
  }
  private async apply(acc: Account, cwd: string, action: McpAction, name: string, value?: boolean | McpAdd): Promise<void> {
    const entry = await this.entry(acc, cwd)
    if (!entry.screen.actions.includes(action) || entry.unavailable.has(action)) return
    if (!entry.statusRead && (action === 'save' || (action === 'remove' && acc.provider === 'claude'))) await this.readStatus(acc, cwd)
    const server = entry.screen.servers.find(s => s.name === name)
    try {
      if (acc.provider === 'codex' && (action === 'save' || action === 'uninstall')) {
        const input = value as McpAdd
        if (action === 'save' && (!input?.config || !name.trim())) throw new Error(t('main:mcpServer'))
        const keyPath = `mcp_servers.${JSON.stringify(name)}`
        const edits = action === 'uninstall' ? [{ keyPath, value: null, mergeStrategy: 'replace' }] : server?.config
          ? [...new Set([...Object.keys(server.config), ...Object.keys(input.config!)])].filter(k => JSON.stringify(input.config![k]) !== JSON.stringify(server.config![k])).map(k => ({ keyPath: `${keyPath}.${JSON.stringify(k)}`, value: input.config![k] ?? null, mergeStrategy: 'replace' }))
          : [{ keyPath, value: Object.fromEntries(Object.entries(input.config!).filter(([, v]) => v !== null)), mergeStrategy: 'replace' }]
        if (edits.length) await this.call(acc, entry, requests.save, { edits, filePath: null, expectedVersion: null })
        await this.call(acc, entry, requests.reconnect, null)
      } else if (action === 'add') {
        const input = value as McpAdd
        if (!input || !input.name.trim() || !input.target.trim() || !entry.screen.transports.includes(input.transport) || (input.scope && !entry.screen.scopes.includes(input.scope))) throw new Error(t('main:mcpServerAddress'))
        await this.cli(acc, cwd, mcpAddArgs(acc.provider, input))
      } else if (action === 'remove' || action === 'logout' || (action === 'login' && acc.provider === 'claude')) {
        await this.cli(acc, cwd, ['mcp', action, name, ...(action === 'remove' && acc.provider === 'claude' && server?.scope && entry.screen.scopes.includes(server.scope) ? ['--scope', server.scope] : [])])
      } else if (acc.provider === 'claude') {
        await this.call(acc, entry, action === 'toggle' ? 'mcp_toggle' : 'mcp_reconnect', { serverName: name, ...(action === 'toggle' ? { enabled: value } : {}) })
      } else if (action === 'login') {
        await this.codexLogin(entry, name)
      } else {
        if (action === 'toggle') await this.call(acc, entry, requests.toggle, { keyPath: `mcp_servers.${JSON.stringify(name)}.enabled`, value, mergeStrategy: 'upsert', filePath: null, expectedVersion: null })
        await this.call(acc, entry, requests.reconnect, null)
      }
      if (action === 'add' || action === 'remove') {
        this.forget(`${acc.id}:${cwd}`); await entry.connection.close()
      } else if (acc.provider === 'codex' && action === 'logout') await this.call(acc, entry, requests.reconnect, null)
      else if (acc.provider === 'claude' && (action === 'login' || action === 'logout')) await this.call(acc, entry, 'mcp_reconnect', { serverName: name })
    } catch (e) { if (missing(acc.provider, e)) { log.warn('mcp', `${acc.provider} ${action} hidden: ${String(e)}`); entry.unavailable.add(action); if (action === 'save' || action === 'uninstall') { entry.unavailable.add('save'); entry.unavailable.add('uninstall') } } else throw e }
  }
  async closeAccount(accountId: string): Promise<void> {
    this.screens.clear(accountId)
    for (const [key, entry] of this.entries) if (key.startsWith(`${accountId}:`)) {
      this.forget(key)
      await (await entry).connection.close()
    }
  }
  async close(): Promise<void> {
    const entries = [...this.entries.values()]
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear(); this.entries.clear()
    for (const entry of entries) { try { await (await entry).connection.close() } catch (e) { log.warn('mcp', `close error: ${String(e)}`) } }
  }
}
