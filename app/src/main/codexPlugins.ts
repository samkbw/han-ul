import { ScreenCache, type ScreenResult } from './screenCache'
import { t } from '../shared/i18n'
import { mkdtempSync, readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Account } from './adapters/types'
import type { CodexAdapter } from './adapters/codex'
import { command, spawnCli } from './adapters/process'
import { log, logOp } from './log'
import type { CodexPlugin, CodexPluginAction, CodexPluginsScreen } from '../shared/codexPlugins'

type Connection = Awaited<ReturnType<CodexAdapter['connectMcp']>>
interface Entry { connection: Connection; methods: Set<string> }
const methods = ['plugin/list', 'plugin/installed', 'plugin/read', 'plugin/install', 'plugin/uninstall', 'marketplace/add', 'marketplace/remove', 'marketplace/upgrade', 'skills/list', 'skills/config/write', 'hooks/list']
export class CodexPlugins {
  readonly screens = new ScreenCache<CodexPluginsScreen>('CodexPlugins')
  private entries = new Map<string, Promise<Entry>>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  constructor(private adapter: Pick<CodexAdapter, 'connectMcp'>, private changed: (accountId: string, cwd: string) => void = () => {}, private schema = async (acc: Account, cwd: string) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hanul-plugins-schema-'))
    try {
      await logOp('codex-plugins', 'schema', () => command((bin, args, account) => spawnCli(bin, args, account, cwd), 'codex', ['app-server', 'generate-json-schema', '--experimental', '--out', dir], acc, 120000))
      return readFileSync(path.join(dir, 'ClientRequest.json'), 'utf8')
    } finally { await rm(dir, { recursive: true, force: true }) }
  }, private idleMs = 5 * 60_000) {}
  private entry(acc: Account, cwd: string) {
    const key = `${acc.id}:${cwd}`
    clearTimeout(this.timers.get(key))
    const timer = setTimeout(() => { void this.closeKey(key).catch(e => log.warn('codex-plugins', String(e))) }, this.idleMs)
    timer.unref?.(); this.timers.set(key, timer)
    let entry = this.entries.get(key)
    if (!entry) {
      entry = logOp('codex-plugins', 'connect', async () => {
        const schema = await this.schema(acc, cwd)
        const supported = new Set(methods.filter(method => schema.includes(`"${method}"`)))
        for (const method of methods) if (!supported.has(method)) log.warn('codex-plugins', `${method} absent from runtime schema; hidden`)
        const notification = (method: string) => {
          if (['skills/changed', 'hook/started', 'hook/completed'].includes(method)) { log.info('codex-plugins', `notification ${method}`); this.changed(acc.id, cwd) }
        }
        const failed = (message: string) => {
          if (this.entries.get(key) !== entry) return
          this.entries.delete(key); clearTimeout(this.timers.get(key)); this.timers.delete(key)
          log.warn('codex-plugins', `connection failed: ${message}`)
        }
        const connection = await this.adapter.connectMcp(acc, cwd, { experimental: schema.includes('"experimentalApi"'), notification, failed })
        return { connection, methods: supported }
      }).catch(e => { if (this.entries.get(key) === entry) { this.entries.delete(key); clearTimeout(this.timers.get(key)); this.timers.delete(key) }; throw e })
      this.entries.set(key, entry)
    }
    return entry
  }
  private async call(entry: Entry, method: string, params: unknown) {
    if (!entry.methods.has(method)) return undefined
    return logOp('codex-plugins', method, () => entry.connection.call(method, params))
  }
  list(acc: Account, cwd: string, forceReload = false) {
    return this.screens.read(acc, cwd, previous => this.readList(acc, cwd, forceReload, previous), { force: forceReload })
  }
  private async readList(acc: Account, cwd: string, forceReload: boolean, previous?: CodexPluginsScreen): Promise<ScreenResult<CodexPluginsScreen>> {
    const entry = await this.entry(acc, cwd)
    const screen: CodexPluginsScreen = { installed: [], available: [], marketplaces: [], skills: [], hooks: [], methods: [], errors: [] }
    const failures = new Map<string, string>()
    let received = false
    const read = async (method: string, params: unknown) => {
      if (!entry.methods.has(method)) return undefined
      try {
        const result = await this.call(entry, method, params)
        received = true
        return result
      } catch (e) { failures.set(method, `${method}: ${String(e)}`); return undefined }
    }
    const [installed, catalog, skills, hooks] = await Promise.all([
      read('plugin/installed', { cwds: [cwd] }), read('plugin/list', { cwds: [cwd], forceRefetch: forceReload }),
      read('skills/list', { cwds: [cwd], forceReload }), read('hooks/list', { cwds: [cwd] })
    ])
    const plugins = (raw: any): CodexPlugin[] => (raw?.marketplaces ?? []).flatMap((m: any) => (m.plugins ?? (log.warn('codex-plugins', `marketplace ${m.name} has no plugins`), [])).map((p: any) => ({ id: p.id, name: p.name, enabled: p.enabled, installed: p.installed, marketplaceName: m.name, marketplacePath: m.path, description: p.interface?.shortDescription, version: p.localVersion ?? p.version, installPolicy: p.installPolicy, availability: p.availability })))
    screen.installed = plugins(installed).filter(p => p.installed)
    screen.available = plugins(catalog)
    screen.marketplaces = (catalog?.marketplaces ?? []).map((m: any) => ({ name: m.name, path: m.path }))
    screen.skills = (skills?.data ?? []).flatMap((d: any) => d.skills)
    screen.hooks = (hooks?.data ?? []).flatMap((d: any) => d.hooks)
    for (const raw of [installed, catalog]) for (const error of raw?.marketplaceLoadErrors ?? []) screen.errors.push(JSON.stringify(error))
    for (const raw of [skills, hooks]) for (const d of raw?.data ?? []) {
      for (const error of d.errors ?? []) screen.errors.push(JSON.stringify(error))
      screen.errors.push(...(d.warnings ?? []))
    }
    screen.methods = [...entry.methods]
    if (previous) {
      if (failures.has('plugin/installed')) screen.installed = previous.installed
      if (failures.has('plugin/list')) {
        screen.available = previous.available
        screen.marketplaces = previous.marketplaces
      }
      if (failures.has('skills/list')) screen.skills = previous.skills
      if (failures.has('hooks/list')) screen.hooks = previous.hooks
    }
    if (!failures.size) return { view: screen, saved: screen }
    log.warn('codex-plugins', 'list request failed: ' + [...failures.keys()].join(', '))
    return { view: { ...screen, errors: [...screen.errors, ...failures.values()] }, saved: received ? screen : null }
  }
  async action(acc: Account, cwd: string, request: CodexPluginAction) {
    const entry = await this.entry(acc, cwd)
    let params: unknown
    switch (request.method) {
      case 'plugin/read': case 'plugin/install': params = { pluginName: request.plugin.name, marketplacePath: request.plugin.marketplacePath ?? null, remoteMarketplaceName: request.plugin.marketplacePath ? null : request.plugin.marketplaceName }; break
      case 'plugin/uninstall': params = { pluginId: request.pluginId }; break
      case 'marketplace/add': params = { source: request.source }; break
      case 'marketplace/remove': case 'marketplace/upgrade': params = { marketplaceName: request.marketplaceName }; break
      case 'skills/config/write': params = { path: request.path, enabled: request.enabled }; break
      default: throw new Error(t('main:pluginRequest'))
    }
    const detail = await this.call(entry, request.method, params)
    const unavailable = !entry.methods.has(request.method)
    const result = await this.list(acc, cwd, request.method !== 'plugin/read')
    const screen = { ...result, errors: [...result.errors] }
    if (request.method !== 'plugin/read' && unavailable) {
      screen.methods = screen.methods.filter(method => method !== request.method)
      screen.mutationError = t('main:pluginMethod', { method: request.method })
    } else if (request.method === 'skills/config/write') {
      const effective = detail?.effectiveEnabled
      if (typeof effective === 'boolean') {
        screen.skills = screen.skills.map(skill => skill.path === request.path ? { ...skill, enabled: effective } : skill)
        if (effective !== request.enabled) {
          screen.mutationError = t(request.enabled ? 'main:skillEnableFailed' : 'main:skillDisableFailed')
        }
      } else {
        screen.mutationError = t('main:skillUnknown')
      }
    }
    for (const error of detail?.errors ?? []) screen.errors.push(JSON.stringify(error))
    if (request.method === 'plugin/install' && detail?.appsNeedingAuth?.length) screen.errors.push(t('main:pluginAuth'))
    return { screen, ...(request.method === 'plugin/read' ? { detail } : {}) }
  }
  private async closeKey(key: string) {
    const entry = this.entries.get(key)
    this.entries.delete(key); clearTimeout(this.timers.get(key)); this.timers.delete(key)
    if (entry) await logOp('codex-plugins', 'close', async () => (await entry).connection.close())
  }
  private async closeKeys(keys: string[]) {
    const results = await Promise.allSettled(keys.map(key => this.closeKey(key)))
    for (const result of results) if (result.status === 'rejected') log.warn('codex-plugins', `close failed: ${String(result.reason)}`)
  }
  async closeAccount(id: string) { this.screens.clear(id); await this.closeKeys([...this.entries.keys()].filter(key => key.startsWith(`${id}:`))) }
  async close() { await this.closeKeys([...this.entries.keys()]) }
}
