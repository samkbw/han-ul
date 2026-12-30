import './helpers/i18n'
import { readFileSync } from 'node:fs'
import { opensPluginsSettings } from '../src/renderer/src/commandPalette'
import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { ClaudeMods } from '../src/main/adapters/claudeMods'
import { ClaudePlugins, pluginArgs } from '../src/main/claudePlugins'
import { modTree } from '../src/shared/modTree'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import type { PluginAction } from '../src/shared/claudePlugins'
import { readInstallApproval } from '../src/shared/claudePlugins'
const account = { id: 'a', name: 'A', provider: 'claude' as const, home: 'C:/isolated-test-account' }
const pane = { id: 'from-runtime', plugin: 'runtime-plugin', title: 'Runtime title' }
test('runtime pane/status/toast shapes are retained; malformed and unknown messages disappear and warn once', async () => {
  const calls: any[] = [], mods = new ClaudeMods(async r => { calls.push(r); return r.subtype === 'ui_attach' ? { surfaces: ['vscode'] } : { panes: [pane], shown_id: pane.id } })
  assert.equal(mods.state.panes.length, 0)
  await mods.snapshot()
  assert.deepEqual(mods.state.panes, [pane]); assert.equal(mods.state.shownId, pane.id)
  mods.receive({ type: 'system', subtype: 'ui_status', plugin: pane.plugin, text: 'Runtime status' })
  assert.equal(mods.state.statuses[pane.plugin], 'Runtime status')
  mods.receive({ type: 'system', subtype: 'ui_status', plugin: pane.plugin, text: { changed: true } })
  assert.deepEqual(mods.state.statuses, {})
  mods.receive({ type: 'system', subtype: 'ui_toast', uuid: 'toast', plugin: pane.plugin, text: 'Runtime toast', timeout_ms: 1000 })
  assert.equal(mods.state.toasts[0].text, 'Runtime toast')
  mods.receive({ type: 'system', subtype: 'ui_toast', plugin: pane.plugin, text: 4 })
  assert.equal(mods.state.toasts.length, 1)
  mods.receive({ type: 'system', subtype: 'ui_panes', panes: [{ id: 'bad' }] })
  assert.deepEqual(mods.state.panes, [])
  mods.receive({ type: 'system', subtype: 'ui_scroll', client_id: 10 })
  assert.equal((mods as any).warned.has('ui_scroll'), true)
  const warnings = (mods as any).warned.size
  mods.receive({ type: 'system', subtype: 'ui_future' }); mods.receive({ type: 'system', subtype: 'ui_future' })
  assert.equal((mods as any).warned.size, warnings + 1)
  assert.equal(calls[0].subtype, 'ui_attach'); assert.equal(calls[0].surface, 'vscode')
})
test('pane contents and actions use the exact extension control requests, without shell or HTML execution', async () => {
  const calls: any[] = [], tree = { type: 'Text', children: ['Only the runtime text'] }
  const mods = new ClaudeMods(async r => { calls.push(r); if (r.subtype === 'ui_attach') return { surfaces: ['vscode'] }; if (r.subtype === 'ui_panes') return { panes: [pane], shown_id: pane.id }; if (r.subtype === 'ui_render') return { hooked: true, tree }; return { shown_id: pane.id, closed: true } })
  await mods.snapshot()
  const request = { component: 'Pane' as const, instanceId: pane.id, props: { title: pane.title }, viewport: { columns: 80, rows: 24, isFullscreen: false } }
  assert.deepEqual(await mods.render(request), modTree(tree, () => undefined))
  assert.deepEqual(calls.at(-1), { subtype: 'ui_render', surface: 'vscode', client_id: calls[0].client_id, component: 'Pane', instance_id: pane.id, props: request.props, viewport: request.viewport })
  await mods.action({ action: 'press', plugin: pane.plugin, handle: 7, key: 'runtime-button' })
  assert.deepEqual(calls.at(-1), { subtype: 'ui_press', surface: 'vscode', client_id: calls[0].client_id, plugin: pane.plugin, handle: 7, key: 'runtime-button' })
  await mods.action({ action: 'show', id: pane.id }); assert.equal(calls.at(-1).subtype, 'ui_pane_show')
  await mods.action({ action: 'close', id: pane.id }); assert.equal(calls.at(-1).subtype, 'ui_close'); assert.deepEqual(mods.state.panes, [])
})
test('unsupported surfaces and changed render responses silently disappear', async () => {
  const missing = new ClaudeMods(async () => { throw new Error('Unknown control request') })
  assert.equal((await missing.snapshot()).available, false)
  assert.equal(await missing.render({ component: 'Pane', instanceId: 'p', props: {}, viewport: { columns: 1, rows: 1, isFullscreen: false } }), null)
  const changed = new ClaudeMods(async r => r.subtype === 'ui_attach' ? { surfaces: ['vscode'] } : r.subtype === 'ui_panes' ? { panes: [] } : { new_shape: true })
  await changed.snapshot()
  assert.equal(await changed.render({ component: 'Pane', instanceId: 'p', props: {}, viewport: { columns: 1, rows: 1, isFullscreen: false } }), null)
  assert.equal(modTree({ type: 'Unexpected', props: {}, children: ['do not render'] }, () => undefined), null)
  assert.equal(modTree({ type: 'Button', props: { label: 'unbound' } }, () => undefined), null)
})
test('hook starts and responses drive only the same start-up and prompt indicators as VS Code', () => {
  const mods = new ClaudeMods(async () => ({}))
  mods.receive({ type: 'system', subtype: 'hook_started', hook_id: 'a', hook_event: 'SessionStart' })
  assert.equal(mods.state.startupHooks, 1)
  mods.receive({ type: 'system', subtype: 'hook_response', hook_id: 'a', hook_event: 'SessionStart', outcome: 'success' })
  assert.equal(mods.state.startupHooks, 0)
  mods.receive({ type: 'system', subtype: 'hook_started', hook_id: 'b', hook_event: 'UserPromptSubmit' })
  assert.equal(mods.state.promptHooks, 1)
  mods.receive({ type: 'assistant' }); assert.equal(mods.state.promptHooks, 0)
  mods.receive({ type: 'system', subtype: 'hook_started', hook_id: 'c', hook_event: 'PreToolUse' })
  assert.equal(mods.state.startupHooks, 0); assert.equal(mods.state.promptHooks, 0)
})
class Cli extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); stdin = new Writable({ write(_c, _e, done) { done() } })
  exitCode: number | null = null; signalCode: string | null = null
  constructor(text: string, code = 0, stderr = '') { super(); setImmediate(() => { this.stdout.end(text); this.stderr.end(stderr); this.exitCode = code; this.emit('close', code) }) }
}
test('plugin list, errors, exact CLI action arguments and reload order match the extension', async () => {
  const calls: string[][] = [], controls: any[] = []
  const mods = new ClaudeMods(async () => ({}))
  mods.receive({ type: 'system', subtype: 'init', plugin_errors: [{ plugin: 'bad@runtime', type: 'future-type', message: 'Runtime failure' }] })
  const adapter = { pluginSessions: new Set([{ account, cwd: 'C:/project', mods, session: { sessionId: 's', mcpRequest: async (r: any) => { controls.push(r); return { commands: [], error_count: 0 } } } }]), onCommands: () => undefined } as unknown as ClaudeAdapter
  const service = new ClaudePlugins(adapter, (_bin, args) => {
    calls.push(args)
    const output = args.includes('--help') ? args.includes('install') ? 'Installation scope: user, project, or local\n' : args.includes('marketplace') ? '  add source\n  remove|rm name\n  update name\n' : '  install|i plugin\n  uninstall|remove|rm plugin\n  update plugin\n  enable plugin\n  disable plugin\n  marketplace command\n'
      : args.includes('list') ? args.includes('marketplace') ? '[{"name":"runtime-market","source":"directory","path":"C:/runtime"}]' : '[{"id":"runtime@market","enabled":true,"scope":"user"}]' : '{}'
    return new Cli(output) as unknown as ChildProcessWithoutNullStreams
  })
  const screen = await service.list(account, 'C:/project')
  assert.equal(screen.installed[0].id, 'runtime@market'); assert.deepEqual(screen.scopes, ['user', 'project', 'local'])
  assert.equal(screen.marketplaces[0].name, 'runtime-market'); assert.match(screen.errors[0], /bad@runtime: Runtime failure/)
  assert.deepEqual(calls[0], ['plugin', 'list', '--json', '--locked-off'])
  assert.deepEqual(calls[1], ['plugin', 'marketplace', 'list', '--json'])
  for (const action of ['install', 'uninstall', 'update', 'enable', 'disable', 'marketplace-add', 'marketplace-remove', 'marketplace-update'] as PluginAction['action'][]) {
    const r = { action, target: 'runtime@market', ...(action.startsWith('marketplace-') ? {} : { scope: 'user' }) }
    const start = calls.length
    await service.action(account, 'C:/project', r)
    const expected = action.startsWith('marketplace-') ? ['plugin', 'marketplace', action.slice(12), '--json', '--', 'runtime@market'] : ['plugin', action, '--scope', 'user', ...(action === 'uninstall' ? [] : ['--json']), '--', 'runtime@market']
    const batch = calls.slice(start)
    const change = batch.findIndex(args => args.includes('--'))
    assert.ok(change > 0)
    assert.deepEqual(batch[0], calls[0])
    assert.deepEqual(batch[change], expected)
    assert.deepEqual(batch[change + 1], calls[0])
    assert.deepEqual(controls.slice(-2), [{ subtype: 'get_settings' }, { subtype: 'reload_plugins' }])
  }
  assert.deepEqual(pluginArgs({ action: 'install', target: '--untrusted', scope: 'user' }), ['plugin', 'install', '--scope', 'user', '--json', '--', '--untrusted'])
  assert.deepEqual(pluginArgs({ action: 'uninstall', target: 'p', scope: 'project' }), ['plugin', 'uninstall', '--scope', 'project', '--', 'p'])
  await assert.rejects(service.action(account, 'C:/project', { action: 'enable', target: 'p', scope: 'invented' }), /지원하지/)
})

test('Claude changes refresh both previously opened views and unsupported list formats disappear silently', async () => {
  let enabled = false, malformed = false
  const service = new ClaudePlugins({ pluginSessions: new Set() } as unknown as ClaudeAdapter, (_bin, args) => {
    if (args[1] === 'enable') enabled = true
    const installed = [{ id: 'p', scope: 'user', enabled }]
    const output = args.includes('--help') ? '  enable plugin' : args[1] !== 'list' ? '[]'
      : malformed ? '{' : JSON.stringify(args.includes('--available') ? { installed, available: [] } : installed)
    return new Cli(output) as unknown as ChildProcessWithoutNullStreams
  })
  const cwd = 'fake'
  await Promise.all([service.list(account, cwd), service.list(account, cwd, true)])
  await service.action(account, cwd, { action: 'enable', target: 'p' })
  assert.equal(service.screens.peek(account, cwd)?.installed[0].enabled, true)
  assert.equal((await service.list(account, cwd, true)).installed[0].enabled, true)
  malformed = true
  const failed = await service.list(account, cwd, true)
  assert.deepEqual(failed.errors, [])
  assert.equal(failed.installed.length, 0)
  assert.deepEqual(service.screens.peek(account, cwd, true)?.errors, [])
})

test('official /plugin and requested /plugins open the Claude dialog before palette submission', () => { assert.equal(opensPluginsSettings('/plugin', 'claude'), true); assert.equal(opensPluginsSettings('/plugins', 'claude'), true); assert.equal(opensPluginsSettings('/plugins', 'codex'), true); assert.equal(opensPluginsSettings('/plugin install x', 'claude'), false) })

test('Claude preserves project state and gates command approval and data preservation on CLI capabilities', async () => {
  const adapter = { pluginSessions: new Set() } as unknown as ClaudeAdapter
  const calls: string[][] = []
  const request = { action: 'install', target: 'plain@fixture', scope: 'project' } as const
  let supported = true, sha256 = 'a'.repeat(64)
  let archiveUrl: string | undefined
  const service = new ClaudePlugins(adapter, (_bin, args) => {
    const verb = args[1]
    if (args.includes('--help')) {
      const help = verb === '--help' ? '  install plugin\n  uninstall plugin' :
        verb === 'uninstall' ? (supported ? '  --keep-data  Preserve data' : '') :
        'Installation scope: user, project\n' + (supported ? '  --accept-command <sha256>  Accept shownCommand.sha256' : '')
      return new Cli(help) as any
    }
    if (args.includes('list')) return new Cli(verb === 'list'
      ? '[{"id":"plain@fixture","enabled":true,"scope":"project","projectEnabled":false}]' : '[]') as any
    calls.push(args)
    if (verb === 'install' && args[args.indexOf('--accept-command') + 1] !== sha256) {
      return new Cli('Command displayed without running it.\n' + JSON.stringify({ command: 'install', outcome: 'failed', plugin: request.target,
        failureCode: archiveUrl ? 'entry_helper_unconfirmed' : 'command_source_refused',
        shownCommand: { kind: archiveUrl ? 'entry_helper' : 'command_source', pluginId: request.target, command: 'echo local fixture', sha256, archiveUrl } }), 1, 'CLI refused execution') as any
    }
    return new Cli('{}') as any
  })
  assert.equal((await service.list(account, 'project')).installed[0].projectEnabled, false)
  await assert.rejects(service.action(account, 'project', { ...request, acceptCommand: sha256 }), /다시 확인/)
  assert.equal(calls.length, 0)
  const challenge = async (action: PluginAction, expected: string) => {
    await assert.rejects(service.action(account, 'project', action), (e: Error) => {
      assert.deepEqual(readInstallApproval(e.message), { pluginId: request.target, command: 'echo local fixture', sha256: expected, ...(archiveUrl ? { archiveUrl } : {}) })
      return true
    })
  }
  await challenge(request, sha256)
  assert.equal(calls.length, 1)
  assert.ok(!calls[0].includes('--accept-command') && !calls[0].includes('--yes'))
  await assert.rejects(service.action(account, 'wrong-project', { ...request, acceptCommand: sha256 }), /다시 확인/)
  await challenge(request, sha256)
  const old = sha256
  sha256 = 'b'.repeat(64)
  await challenge({ ...request, acceptCommand: old }, sha256)
  await service.action(account, 'project', { ...request, acceptCommand: sha256 })
  assert.deepEqual(calls.at(-1), ['plugin', 'install', '--scope', 'project', '--accept-command', sha256, '--json', '--', request.target])
  await assert.rejects(service.action(account, 'project', { ...request, acceptCommand: sha256 }), /다시 확인/)
  archiveUrl = 'https://fixture.invalid/archive.zip'
  await challenge(request, sha256)
  await service.action(account, 'project', { ...request, action: 'uninstall', keepData: true })
  assert.deepEqual(calls.at(-1), ['plugin', 'uninstall', '--scope', 'project', '--keep-data', '--', request.target])
  supported = false
  await assert.rejects(service.action(account, 'project', { ...request, action: 'uninstall', keepData: true }), /데이터 보존/)
  await assert.rejects(service.action(account, 'project', request), /CLI refused execution/)
})

test('reload retains init diagnostics while errors remain and clears them when the official count is zero', () => {
  const mods = new ClaudeMods(async () => ({}))
  mods.receive({ type: 'system', subtype: 'init', plugin_errors: [{ plugin: 'p', type: 'new-type', message: 'load failed' }] })
  mods.reloaded({ error_count: 1 }); assert.deepEqual(mods.pluginErrors, ['p: load failed'])
  mods.reloaded({ error_count: 0 }); assert.deepEqual(mods.pluginErrors, [])
  mods.reloaded({ error_count: 2 }); assert.deepEqual(mods.pluginErrors, ['플러그인 로드 오류 2개'])
})

test('detach uses only the client id, is idempotent, and reload preserves attachment', async () => {
  const calls: any[] = []
  const mods = new ClaudeMods(async r => { calls.push(r); return r.subtype === 'ui_attach' ? { surfaces: ['vscode'] } : { panes: [] } })
  await mods.snapshot(); mods.reloaded({ error_count: 0 }); await mods.snapshot()
  assert.equal(calls.filter(r => r.subtype === 'ui_attach').length, 1)
  await mods.action({ action: 'detach' }); await mods.detach()
  assert.deepEqual(calls.at(-1), { subtype: 'ui_detach', client_id: calls[0].client_id })
  assert.equal(calls.filter(r => r.subtype === 'ui_detach').length, 1)
  assert.equal(mods.state.available, false)
  await mods.snapshot()
  assert.equal(calls.filter(r => r.subtype === 'ui_attach').length, 2)
})

test('detach during pending attach cannot restore the closed view', async () => {
  let attached!: (value: unknown) => void
  const calls: any[] = []
  const mods = new ClaudeMods(async r => { calls.push(r); return r.subtype === 'ui_attach' ? new Promise(resolve => { attached = resolve }) : {} })
  const snapshot = mods.snapshot()
  await mods.detach(); attached({ surfaces: ['vscode'] }); await snapshot
  assert.equal(mods.state.available, false)
  assert.deepEqual(calls.map(r => r.subtype), ['ui_attach', 'ui_detach'])
})

class SessionChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough()
  exitCode: number | null = null; signalCode: string | null = null
  sent: any[] = []
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    const m = JSON.parse(String(chunk)); this.sent.push(m)
    if (m.type === 'control_request') queueMicrotask(() => this.message({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: m.request.subtype === 'ui_attach' ? { surfaces: ['vscode'] } : { panes: [] } } }))
    done()
  } })
  message(m: any) { this.stdout.write(JSON.stringify(m) + '\n') }
  kill(): boolean { this.exitCode = 0; this.emit('exit', 0, null); return true }
}

test('later init updates plugin diagnostics and session close detaches before exit', async () => {
  const child = new SessionChild(), adapter = new ClaudeAdapter(() => child as unknown as ChildProcessWithoutNullStreams)
  const session = await adapter.open({ acc: account, cwd: 'C:/project', role: 'lead', instructions: '' })
  try {
    const entry = [...adapter.pluginSessions][0]
    child.message({ type: 'system', subtype: 'init', session_id: 'original', plugin_errors: ['first'] })
    child.message({ type: 'system', subtype: 'init', session_id: 'ignored', plugin_errors: [{ plugin: 'later', message: 'updated' }] })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(entry.mods.pluginErrors, ['later: updated'])
    assert.equal(session.sessionId, 'original')
    await entry.mods.snapshot(); await session.close()
    assert.equal(child.sent.at(-1).request.subtype, 'ui_detach')
    assert.equal(adapter.pluginSessions.size, 0)
  } finally { if (child.exitCode === null) child.kill() }
})

test('successful CLI change survives reload failure and all account sessions are attempted', async () => {
  const attempts: string[] = [], notices: string[] = []
  const entries = ['good', 'bad', 'other'].map(id => ({ account: id === 'other' ? { ...account, id: 'other' } : account, cwd: 'C:/project', mods: new ClaudeMods(async () => ({})), reloadFailed: () => notices.push(id), session: { sessionId: id, mcpRequest: async (r: any) => { attempts.push(`${id}:${r.subtype}`); if (id === 'bad') throw new Error('reload refused'); return { commands: [], error_count: 0 } } } }))
  const adapter = { pluginSessions: new Set(entries), onCommands: () => undefined } as unknown as ClaudeAdapter
  const service = new ClaudePlugins(adapter, (_bin, args) => new Cli(args.includes('--help') ? args.includes('install') ? 'Installation scope: user' : '  enable plugin' : args.includes('list') ? '[]' : '{}') as unknown as ChildProcessWithoutNullStreams)
  await assert.doesNotReject(service.action(account, 'C:/project', { action: 'enable', target: 'p', scope: 'user' }))
  assert.deepEqual(attempts.sort(), ['bad:get_settings', 'good:get_settings', 'good:reload_plugins'])
  assert.deepEqual(notices, ['bad'])
})

test('reload failure notice is delivered only to a live lead session', async () => {
  for (const role of ['lead', 'worker'] as const) {
    const child = new SessionChild(), adapter = new ClaudeAdapter(() => child as unknown as ChildProcessWithoutNullStreams)
    const session = await adapter.open({ acc: account, cwd: 'C:/project', role, instructions: '' })
    const notices: unknown[] = []
    session.onNotice!(n => notices.push(n))
    const entry = [...adapter.pluginSessions][0]
    try {
      entry.reloadFailed!()
      assert.equal(notices.length, role === 'lead' ? 1 : 0)
      await session.close(); entry.reloadFailed!()
      assert.equal(notices.length, role === 'lead' ? 1 : 0)
    } finally { if (child.exitCode === null) child.kill() }
  }
})


test('view cleanup detaches on unmount or session switch and late actions cannot reattach', () => {
  const source = readFileSync(new URL('../src/renderer/src/components/ClaudeMods.tsx', import.meta.url), 'utf8')
  assert.ok(source.includes("liveSession.current = null; unsubscribe(); void api.invoke('plugins.modAction', sessionId, { action: 'detach' })"))
  assert.ok(source.includes('}, [sessionId, updateState])'))
  assert.ok(source.includes('api.onClaudeModsChanged(id => { if (id === sessionId) void pull() })'))
  assert.ok(!source.includes('setInterval('))
  assert.ok(source.includes("liveSession.current === sessionId ? api.invoke('plugins.mods', sessionId) : null"))
})

test('failed marketplace keeps just that list while plugin changes are saved', async () => {
  let offline = false
  const service = new ClaudePlugins({ pluginSessions: new Set() } as unknown as ClaudeAdapter, (_bin, args) => {
    const market = args.includes('marketplace')
    const output = args.includes('--help') ? '' : market ? '[{"name":"demo","source":"directory"}]'
      : offline ? '[]' : '[{"id":"p","enabled":true,"scope":"user"}]'
    return new Cli(output, market && offline ? 1 : 0, market && offline ? 'offline' : '') as unknown as ChildProcessWithoutNullStreams
  })
  await service.list(account, 'fake')
  offline = true
  const result = await service.list(account, 'fake')
  assert.match(result.errors.join(), /offline/)
  const saved = service.screens.peek(account, 'fake')!
  assert.deepEqual(saved.installed, [])
  assert.equal(saved.marketplaces[0].name, 'demo')
  assert.deepEqual(saved.errors, [])
})
