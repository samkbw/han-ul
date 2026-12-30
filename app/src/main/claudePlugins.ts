import { ScreenCache, type ScreenResult } from './screenCache'
import { t } from '../shared/i18n'
import { claudeCommands } from './commands'
import type { Account } from './adapters/types'
import type { ClaudeAdapter } from './adapters/claude'
import { spawnCli, killChild, type SpawnCli } from './adapters/process'
import { log, logOp } from './log'
import { INSTALL_APPROVAL_PREFIX } from '../shared/claudePlugins'
import type { ModAction, ModRender, ModSnapshot, PluginAction, PluginsScreen } from '../shared/claudePlugins'
const emptyMods = (): ModSnapshot => ({ available: false, panes: [], shownId: null, statuses: {}, toasts: [], revision: 0 })
class PluginCliError extends Error {
  constructor(readonly stdout: string, message: string) { super(message) }
}
function shownInstallCommand(stdout: string) {
  try {
    const value = JSON.parse(stdout.slice(stdout.lastIndexOf('\n') + 1))
    const shown = value?.shownCommand
    if (value?.command !== 'install' || value.outcome !== 'failed' || typeof shown?.pluginId !== 'string' ||
        shown.pluginId !== value.plugin || typeof shown.command !== 'string' || !shown.command.trim() ||
        typeof shown.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(shown.sha256)) return
    const approval = { pluginId: shown.pluginId, command: shown.command, sha256: shown.sha256 }
    if (shown.kind === 'command_source' && value.failureCode === 'command_source_refused') return approval
    if (shown.kind === 'entry_helper' && value.failureCode === 'entry_helper_unconfirmed' &&
        typeof shown.archiveUrl === 'string' && shown.archiveUrl.startsWith('https://')) return { ...approval, archiveUrl: shown.archiveUrl }
  } catch { /* A human-readable failure does not establish an approval challenge. */ }
}
export function pluginArgs(r: PluginAction): string[] {
  const marketplace = r.action.startsWith('marketplace-')
  const verb = marketplace ? r.action.slice('marketplace-'.length) : r.action
  return ['plugin', ...(marketplace ? ['marketplace'] : []), verb, ...(!marketplace && r.scope ? ['--scope', r.scope] : []),
    ...(r.action === 'uninstall' && r.keepData ? ['--keep-data'] : []),
    ...(r.action === 'install' && r.acceptCommand ? ['--accept-command', r.acceptCommand] : []),
    ...(r.action === 'uninstall' ? [] : ['--json']), '--', r.target]
}
export class ClaudePlugins {
  readonly screens = new ScreenCache<PluginsScreen>('ClaudePlugins')
  private warned = new Set<string>()
  private approvals = new Map<string, { cwd: string; target: string; scope?: string; sha256: string }>()
  constructor(private adapter: ClaudeAdapter, private spawn: SpawnCli = spawnCli) {}
  private warn(name: string) { if (!this.warned.has(name)) { this.warned.add(name); log.warn('plugins', `${name} unavailable or changed; hidden`) } }
  private run(acc: Account, cwd: string, args: string[]): Promise<string> {
    return logOp('plugins', args.slice(0, 3).join(' '), () => new Promise((resolve, reject) => {
      const child = this.spawn('claude', args, acc, cwd)
      let stdout = '', stderr = ''
      child.stdout.on('data', d => { stdout += d }); child.stderr.on('data', d => { stderr += d })
      const timer = setTimeout(() => { void killChild(child); reject(new Error(t('main:pluginTimeout'))) }, 180000)
      child.once('error', e => { clearTimeout(timer); reject(e) })
      child.once('close', code => { clearTimeout(timer); code === 0 ? resolve(stdout.trim()) : reject(new PluginCliError(stdout.trim(), stderr.trim() || stdout.trim() || `Claude: ${code}`)) })
    }))
  }
  list(acc: Account, cwd: string, available = false, force = false) {
    return this.screens.read(acc, cwd, previous => this.readList(acc, cwd, available, previous), { available, force })
  }
  private async readList(acc: Account, cwd: string, available = false, previous?: PluginsScreen): Promise<ScreenResult<PluginsScreen>> {
    const screen: PluginsScreen = { installed: [], available: [], marketplaces: [], errors: [], scopes: [], actions: [] }
    const failures: string[] = []
    const [plugins, marketplaces, help, installHelp] = await Promise.allSettled([
      this.run(acc, cwd, ['plugin', 'list', '--json', ...(available ? ['--available'] : []), '--locked-off']),
      this.run(acc, cwd, ['plugin', 'marketplace', 'list', '--json']),
      this.run(acc, cwd, ['plugin', '--help']), this.run(acc, cwd, ['plugin', 'install', '--help'])
    ])
    let output: string | undefined
    if (plugins.status === 'fulfilled') output = plugins.value
    else if (/unknown option ['"]--locked-off/.test(String(plugins.reason))) {
      try { output = await this.run(acc, cwd, ['plugin', 'list', '--json', ...(available ? ['--available'] : [])]) }
      catch (e) { failures.push(String(e)) }
    } else failures.push(String(plugins.reason))
    if (output !== undefined) {
      try {
        const value = JSON.parse(output), installed = available ? value.installed : value
        if (!Array.isArray(installed) || !installed.every((p: any) => typeof p.id === 'string' && typeof p.enabled === 'boolean' && typeof p.scope === 'string')) this.warn('plugin list')
        else screen.installed = installed
        if (available) {
          if (Array.isArray(value.available) && value.available.every((p: any) => typeof p.name === 'string' && typeof p.pluginId === 'string' && typeof p.marketplaceName === 'string')) screen.available = value.available
          else this.warn('available plugins')
        }
      } catch { this.warn('plugin list JSON') }
    }
    if (marketplaces.status === 'fulfilled') {
      try { const value = JSON.parse(marketplaces.value); if (Array.isArray(value) && value.every((m: any) => typeof m.name === 'string' && typeof m.source === 'string')) screen.marketplaces = value; else this.warn('marketplace list') } catch { this.warn('marketplace list JSON') }
    } else failures.push(String(marketplaces.reason))
    if (help.status === 'fulfilled') for (const verb of ['install', 'uninstall', 'update', 'enable', 'disable']) if (new RegExp(`^\\s*${verb}(?:\\||\\s|$)`, 'm').test(help.value)) screen.actions.push(verb)
    if (help.status === 'fulfilled' && /^\s*marketplace(?:\s|$)/m.test(help.value)) {
      try { const text = await this.run(acc, cwd, ['plugin', 'marketplace', '--help']); for (const verb of ['add', 'remove', 'update']) if (new RegExp(`^\\s*${verb}(?:\\||\\s|$)`, 'm').test(text)) screen.actions.push(`marketplace-${verb}`) } catch { this.warn('marketplace commands') }
    }
    if (installHelp.status === 'fulfilled') {
      screen.scopes = /Installation scope: ([^\n]+)/.exec(installHelp.value)?.[1].split(/,| or /).map(s => s.trim()).filter(Boolean) ?? []
      screen.installApprovalSupported = /^\s*--accept-command <sha256>\s/m.test(installHelp.value) && installHelp.value.includes('shownCommand.sha256')
    }
    if (screen.actions.includes('uninstall')) {
      try { screen.keepDataSupported = /^\s*--keep-data\s/m.test(await this.run(acc, cwd, ['plugin', 'uninstall', '--help'])) }
      catch { this.warn('plugin uninstall options') }
    }
    if (help.status === 'rejected') this.warn('plugin commands')
    if (installHelp.status === 'rejected') this.warn('plugin install options')
    if (previous && output === undefined) {
      screen.installed = previous.installed
      screen.available = previous.available
    }
    if (previous && marketplaces.status === 'rejected') screen.marketplaces = previous.marketplaces
    for (const entry of this.adapter.pluginSessions) if (entry.account.id === acc.id) screen.errors.push(...entry.mods.pluginErrors)
    screen.errors = [...new Set(screen.errors)]
    if (!failures.length) return { view: screen, saved: screen }
    log.warn('plugins', 'list request failed')
    return { view: { ...screen, errors: [...screen.errors, ...failures] }, saved: output !== undefined || marketplaces.status === 'fulfilled' ? screen : null }
  }
  async action(acc: Account, cwd: string, r: PluginAction, available = false) {
    await this.apply(acc, cwd, r)
    if (this.screens.peek(acc, cwd, !available)) {
      void this.list(acc, cwd, !available, true).catch(() => log.warn('plugins', 'alternate list failed'))
    }
    return this.list(acc, cwd, available, true)
  }
  private async apply(acc: Account, cwd: string, r: PluginAction): Promise<void> {
    if (!r.target.trim() || r.target.length > 4096) throw new Error(t('main:enterPlugin'))
    const { view: screen } = await this.readList(acc, cwd)
    if (!screen.actions.includes(r.action) || r.scope !== undefined && !screen.scopes.includes(r.scope)) throw new Error(t('main:cliActionUnsupported'))
    if (r.keepData && (r.action !== 'uninstall' || !screen.keepDataSupported)) throw new Error(t('main:keepDataUnsupported'))
    if (r.action === 'install' || r.acceptCommand !== undefined) {
      const pending = this.approvals.get(acc.id)
      this.approvals.delete(acc.id)
      if (r.acceptCommand !== undefined && (r.action !== 'install' || !pending || pending.cwd !== cwd ||
          pending.target !== r.target || pending.scope !== r.scope || pending.sha256 !== r.acceptCommand)) {
        throw new Error(t('main:checkInstallCommand'))
      }
    }
    const approvalSupported = r.action === 'install' && screen.installApprovalSupported
    if (r.acceptCommand && !approvalSupported) throw new Error(t('main:approvalUnsupported'))
    try { await this.run(acc, cwd, pluginArgs(r)) }
    catch (e) {
      const shown = approvalSupported && e instanceof PluginCliError ? shownInstallCommand(e.stdout) : undefined
      if (shown) {
        this.approvals.set(acc.id, { cwd, target: r.target, scope: r.scope, sha256: shown.sha256 })
        throw new Error(INSTALL_APPROVAL_PREFIX + JSON.stringify(shown))
      }
      if (!r.acceptCommand && r.action !== 'uninstall' && /unknown option ['"]--json/.test(String(e))) await this.run(acc, cwd, pluginArgs(r).filter(a => a !== '--json'))
      else throw e
    }
    await this.reload(acc)
  }
  async reload(acc: Account) {
    await Promise.allSettled([...this.adapter.pluginSessions].filter(e => e.account.id === acc.id).map(async e => {
      try { await logOp('plugins', 'reload_plugins', async () => { await e.session.mcpRequest!({ subtype: 'get_settings' }); const result = await e.session.mcpRequest!({ subtype: 'reload_plugins' }); this.adapter.onCommands(e.account, e.cwd, claudeCommands(result)); e.mods.reloaded(result) }) }
      catch (error) { log.warn('plugins', `reload_plugins: ${String(error)}`); e.reloadFailed?.() }
    }))
  }
  private entry(sessionId: string) { return [...this.adapter.pluginSessions].find(e => e.session.sessionId === sessionId) }
  async snapshot(sessionId: string) { return this.entry(sessionId)?.mods.snapshot() ?? emptyMods() }
  async render(sessionId: string, r: ModRender) { return this.entry(sessionId)?.mods.render(r) ?? null }
  async modAction(sessionId: string, r: ModAction) { await this.entry(sessionId)?.mods.action(r) }
}
