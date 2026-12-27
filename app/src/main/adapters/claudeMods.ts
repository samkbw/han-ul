import { t } from '../../shared/i18n'
import { modTree } from '../../shared/modTree'
import type { ModAction, ModRender, ModSnapshot, PluginPane } from '../../shared/claudePlugins'
import { log, logOp } from '../log'
const object = (v: any): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v)
export class ClaudeMods {
  readonly state: ModSnapshot = { available: false, panes: [], shownId: null, statuses: {}, toasts: [], revision: 0 }
  pluginErrors: string[] = []
  private warned = new Set<string>()
  private clientId = crypto.randomUUID()
  private hooks = new Map<string, { event: string; started: number }>()
  private attached = false
  private attachEpoch = 0
  private disabled = false
  // changed: Claude가 보내는 ui_* 알림·훅 수 변화 등 상태가 바뀔 때마다 부른다(화면은 이 알림을 받을 때만 다시 읽는다)
  constructor(private call: (r: Record<string, unknown>) => Promise<any>, private changed: () => void = () => undefined) {}
  warn(key: string) { if (!this.warned.has(key)) { this.warned.add(key); log.warn('claude-mods', `unsupported or changed ${key}; hidden`) } }
  receive(m: any): boolean {
    if (m.type === 'result' || m.type === 'assistant' || m.type === 'stream_event') {
      for (const [id, h] of this.hooks) if (h.event === 'UserPromptSubmit') this.hooks.delete(id)
      if (this.state.promptHooks) { this.state.promptHooks = 0; this.changed() }
    }
    if (m.type !== 'system') return false
    if ((m.subtype === 'hook_started' || m.subtype === 'hook_response') && typeof m.hook_id === 'string' && typeof m.hook_event === 'string') {
      if (m.subtype === 'hook_started') { this.hooks.set(m.hook_id, { event: m.hook_event, started: Date.now() }); log.info('claude-hooks', `${m.hook_event} ${m.hook_id} start`) }
      else { const h = this.hooks.get(m.hook_id); this.hooks.delete(m.hook_id); (m.outcome === 'error' ? log.error : log.info)('claude-hooks', `${m.hook_event} ${m.hook_id} ${m.outcome === 'error' ? 'error' : 'done'} ${h ? Date.now() - h.started : 0}ms outcome=${m.outcome}`) }
      this.state.startupHooks = [...this.hooks.values()].filter(h => h.event === 'SessionStart' || h.event === 'Setup').length
      this.state.promptHooks = [...this.hooks.values()].filter(h => h.event === 'UserPromptSubmit').length
      this.changed()
      return true
    }
    if (m.subtype === 'init') {
      this.pluginErrors = Array.isArray(m.plugin_errors) ? m.plugin_errors.flatMap((e: any) => object(e) && typeof e.message === 'string' ? [`${e.plugin ?? ''}: ${e.message}`] : typeof e === 'string' ? [e] : []) : []
      return false
    }
    if (typeof m.subtype !== 'string' || !m.subtype.startsWith('ui_')) return false
    const name = m.subtype
    if ((name === 'ui_scroll' || name === 'ui_focus') && typeof m.client_id === 'string' && m.client_id !== this.clientId) return true
    if (name === 'ui_status' && typeof m.plugin === 'string' && m.text !== null && typeof m.text !== 'string') delete this.state.statuses[m.plugin]
    if (name === 'ui_panes') this.roster(m)
    else if (name === 'ui_status' && typeof m.plugin === 'string' && (m.text === null || typeof m.text === 'string')) {
      if (m.text === null) delete this.state.statuses[m.plugin]; else this.state.statuses[m.plugin] = m.text
    } else if (name === 'ui_toast' && typeof m.plugin === 'string' && typeof m.text === 'string') {
      const timeout = typeof m.timeout_ms === 'number' && Number.isFinite(m.timeout_ms) ? m.timeout_ms : 4000
      this.state.toasts.push({ id: typeof m.uuid === 'string' ? m.uuid : crypto.randomUUID(), plugin: m.plugin, text: m.text, expires: Date.now() + timeout })
    } else if (name === 'ui_log' && typeof m.plugin === 'string' && typeof m.text === 'string') log.info('claude-mods', `${m.plugin}: ${m.text}`)
    else if (name === 'ui_scroll' && m.client_id === this.clientId && ['Pane', 'AbovePrompt'].includes(m.component) && typeof m.instance_id === 'string' && typeof m.offset === 'number' && Number.isFinite(m.offset)) this.state.scroll = { component: m.component, instanceId: m.instance_id, offset: m.offset, followEnd: m.follow_end === true }
    else if (name === 'ui_focus' && m.client_id === this.clientId && ['Pane', 'AbovePrompt'].includes(m.component) && typeof m.instance_id === 'string' && typeof m.plugin === 'string' && typeof m.key === 'string') this.state.focus = { component: m.component, instanceId: m.instance_id, plugin: m.plugin, key: m.key }
    else if (name === 'ui_invalidate' && (m.instances === undefined || Array.isArray(m.instances) && m.instances.every((i: any) => object(i) && typeof i.surface === 'string' && typeof i.component === 'string' && typeof i.instance_id === 'string'))) { /* Draw again after the runtime invalidates its tree. */ }
    else if (name !== 'ui_placed') this.warn(name)
    this.state.revision++
    this.changed()
    return true
  }
  private roster(r: any) {
    if (!object(r) || !Array.isArray(r.panes) || r.panes.some((p: any) => !object(p) || typeof p.id !== 'string' || typeof p.plugin !== 'string' || (p.title !== undefined && typeof p.title !== 'string')) || (r.shown_id !== undefined && r.shown_id !== null && typeof r.shown_id !== 'string')) {
      this.state.panes = []; this.state.shownId = null; this.warn('ui_panes'); return
    }
    this.state.panes = r.panes.map((p: any): PluginPane => ({ id: p.id, plugin: p.plugin, title: p.title ?? p.id, ...(typeof p.background_color === 'string' ? { backgroundColor: p.background_color } : {}), ...(p.close_on_escape === true ? { closeOnEscape: true } : {}), ...(p.hold_toasts === true ? { holdToasts: true } : {}), ...(typeof p.rows === 'number' ? { rows: p.rows } : {}), ...(typeof p.columns === 'number' ? { columns: p.columns } : {}) }))
    this.state.shownId = r.shown_id ?? null
    this.state.focusedId = typeof r.focused_id === 'string' ? r.focused_id : null
    this.state.focusRequestedId = typeof r.focus_requested_id === 'string' ? r.focus_requested_id : null
  }
  reloaded(r: any) { if (r?.error_count === 0) this.pluginErrors = []; else if (typeof r?.error_count === 'number' && r.error_count > 0 && !this.pluginErrors.length) this.pluginErrors = [t('ai:pluginErrors', { count: r.error_count })]; this.disabled = false; this.state.revision++; this.changed() }
  async detach(): Promise<void> {
    if (!this.attached) return
    this.attachEpoch++; this.attached = false; this.state.available = false
    try { await logOp('claude-mods', 'ui_detach', () => this.call({ subtype: 'ui_detach', client_id: this.clientId })) }
    catch (error) { log.warn('claude-mods', `ui_detach: ${String(error)}`) }
  }
  async snapshot(): Promise<ModSnapshot> {
    if (!this.attached && !this.disabled) {
      this.attached = true
      const epoch = ++this.attachEpoch
      try {
        const r = await logOp('claude-mods', 'ui_attach', () => this.call({ subtype: 'ui_attach', surface: 'vscode', client_id: this.clientId, viewport: { columns: 100, rows: 30, isFullscreen: false } }))
        if (epoch !== this.attachEpoch) return this.state
        if (!Array.isArray(r?.surfaces) || !r.surfaces.includes('vscode')) throw new Error('surface unavailable')
        this.state.available = true
        const panes = await this.call({ subtype: 'ui_panes', client_id: this.clientId })
        if (epoch === this.attachEpoch) this.roster(panes)
      } catch { if (epoch === this.attachEpoch) { this.disabled = true; this.state.available = false; this.warn('ui_attach') } }
    }
    this.state.toasts = this.state.toasts.filter(t => t.expires > Date.now())
    return this.state
  }
  async render(r: ModRender): Promise<unknown> {
    if (!this.state.available || this.disabled) return null
    try {
      const value = await this.call({ subtype: 'ui_render', surface: 'vscode', client_id: this.clientId, component: r.component, instance_id: r.instanceId, props: r.props, viewport: r.viewport })
      if (!object(value) || typeof value.hooked !== 'boolean' || !('tree' in value)) { this.warn('ui_render'); return null }
      return value.hooked ? modTree(value.tree, name => this.warn(name)) : null
    } catch { this.disabled = true; this.state.available = false; this.warn('ui_render'); return null }
  }
  async action(r: ModAction): Promise<void> {
    if (r.action === 'detach') { await this.detach(); return }
    if (!this.state.available || this.disabled) return
    try {
      if (r.action === 'scroll') {
        const value = await this.call({ subtype: 'ui_scroll', surface: 'vscode', client_id: this.clientId, component: r.component, instance_id: r.instanceId, offset: r.offset, by: r.by, body_rows: r.bodyRows, content_rows: r.contentRows })
        // 사용자가 화면에서 직접 굴린 스크롤의 응답은 화면 위치로 되돌려 적용하지 않는다(화면이 이미 그 자리이고, 되돌리면 줄 수 계산 차이로 위로 튄다).
        // 패널이 스스로 옮기는 스크롤(ui_scroll 알림)만 화면에 적용한다
        if (typeof value?.offset === 'number' && value.offset !== r.offset) log.info('claude-mods', `scroll ${r.instanceId} asked=${r.offset} got=${value.offset} followEnd=${value.follow_end === true} rows=${r.bodyRows}/${r.contentRows}`)
      } else if (r.action === 'element-focus') {
        await this.call({ subtype: 'ui_focus', surface: 'vscode', client_id: this.clientId, component: r.component, instance_id: r.instanceId, is_held: r.isHeld, element: r.element, by: 'person' })
      } else if (r.action === 'show' || r.action === 'close' || r.action === 'focus') {
        const value = await this.call({ subtype: r.action === 'show' ? 'ui_pane_show' : r.action === 'close' ? 'ui_close' : 'ui_pane_focus', id: r.id, surface: 'vscode', client_id: this.clientId })
        if (r.action === 'focus') { this.state.focusedId = typeof value?.focused_id === 'string' ? value.focused_id : null; this.state.focusRequestedId = null }
        if (r.action === 'show') this.state.shownId = typeof value?.shown_id === 'string' ? value.shown_id : null
        if (r.action === 'close' && value?.closed === true) { this.state.panes = this.state.panes.filter(p => p.id !== r.id); if (this.state.shownId === r.id) this.state.shownId = null }
      } else if ('plugin' in r) {
        await this.call({ subtype: `ui_${r.action}`, surface: 'vscode', client_id: this.clientId, plugin: r.plugin, handle: r.handle, ...(r.key !== undefined && { key: r.key }), ...(r.href !== undefined && { href: r.href }), ...(r.action !== 'press' && { value: r.value, component: r.component, instance_id: r.instanceId }), ...(r.action === 'input' && { kind: r.kind }) })
      }
      this.state.revision++
      this.changed()
    } catch { this.warn(`ui_${r.action}`) }
  }
}
