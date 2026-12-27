import './helpers/i18n'
import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexPlugins } from '../src/main/codexPlugins'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { CodexAdapter } from '../src/main/adapters/codex'
import { CodexPluginsRequests, matchesCodexPluginsProject, CODEX_PLUGINS_CHANGED } from '../src/shared/codexPlugins'
import { WindowRegistry } from '../src/main/windowRegistry'
import type { CodexPlugin, CodexPluginAction } from '../src/shared/codexPlugins'
const account = { id: 'codex-test', provider: 'codex' as const, name: 'Codex', home: 'C:/test-home' }
const cwd = 'C:/test-project'
const methods = ['plugin/list', 'plugin/installed', 'plugin/read', 'plugin/install', 'plugin/uninstall', 'marketplace/add', 'marketplace/remove', 'marketplace/upgrade', 'skills/list', 'skills/config/write', 'hooks/list']
const plugin: CodexPlugin = { id: 'runtime@market', name: 'runtime', enabled: true, installed: true, marketplaceName: 'market', marketplacePath: 'C:/runtime/market.json', installPolicy: 'AVAILABLE' }
function fixture(failure?: (method: string) => void, idleMs = 300000, supported = methods, effectiveEnabled = true) {
  const calls: { method: string; params: any }[] = []
  let closed = 0, connections = 0, notification: ((method: string, params: unknown) => void) | undefined
  const changed: { accountId: string; cwd: string }[] = []
  const service = new CodexPlugins({ connectMcp: async (_a, _c, options) => {
    connections++; notification = options?.notification
    return { close: async () => { closed++ }, call: async (method, params) => {
      calls.push({ method, params }); failure?.(method)
      if (method.startsWith('plugin/') && ['plugin/list', 'plugin/installed'].includes(method)) return { marketplaces: [{ name: 'market', path: plugin.marketplacePath, plugins: [plugin] }] }
      if (method === 'skills/list') return { data: [{ skills: [{ name: 'runtime-skill', path: 'C:/runtime/SKILL.md', enabled: false }], errors: [] }] }
      if (method === 'skills/config/write') return { effectiveEnabled }
      if (method === 'hooks/list') return { data: [{ hooks: [{ key: 'runtime-hook', eventName: 'sessionStart' }], errors: [], warnings: [] }] }
      return { plugin: { summary: plugin } }
    } }
  } }, (accountId, cwd) => changed.push({ accountId, cwd }), async () => JSON.stringify(supported), idleMs)
  return { service, calls, changed, notify: (method: string) => notification?.(method, {}), closed: () => closed, connections: () => connections }
}
test('lists contain runtime values only, reuse account/cwd connection and forward official notifications', async () => {
  const f = fixture()
  try {
    const screen = await f.service.list(account, cwd)
    assert.equal(screen.installed[0].id, plugin.id); assert.equal(screen.available[0].name, plugin.name)
    assert.equal(screen.skills[0].name, 'runtime-skill'); assert.equal(screen.hooks[0].key, 'runtime-hook')
    assert.deepEqual(f.calls.map(c => c.params), [{ cwds: [cwd] }, { cwds: [cwd], forceRefetch: false }, { cwds: [cwd], forceReload: false }, { cwds: [cwd] }])
    await f.service.list(account, cwd); assert.equal(f.connections(), 1)
    for (const method of ['skills/changed', 'hook/started', 'hook/completed', 'unknown']) f.notify(method)
    assert.deepEqual(f.changed, Array(3).fill({ accountId: account.id, cwd }))
    await f.service.list(account, 'C:/another-project'); assert.equal(f.connections(), 2)
  } finally { await f.service.close() }
  assert.equal(f.closed(), 2)
})
test('actions send exact official parameters and refresh skills and catalog after mutation', async () => {
  const f = fixture()
  const cases: [CodexPluginAction, any][] = [
    [{ method: 'plugin/read', plugin }, { pluginName: 'runtime', marketplacePath: plugin.marketplacePath, remoteMarketplaceName: null }],
    [{ method: 'plugin/install', plugin }, { pluginName: 'runtime', marketplacePath: plugin.marketplacePath, remoteMarketplaceName: null }],
    [{ method: 'plugin/install', plugin: { ...plugin, marketplacePath: null } }, { pluginName: 'runtime', marketplacePath: null, remoteMarketplaceName: 'market' }],
    [{ method: 'plugin/uninstall', pluginId: plugin.id }, { pluginId: plugin.id }],
    [{ method: 'marketplace/add', source: 'runtime-source' }, { source: 'runtime-source' }],
    [{ method: 'marketplace/remove', marketplaceName: 'market' }, { marketplaceName: 'market' }],
    [{ method: 'marketplace/upgrade', marketplaceName: 'market' }, { marketplaceName: 'market' }],
    [{ method: 'skills/config/write', path: 'C:/runtime/SKILL.md', enabled: true }, { path: 'C:/runtime/SKILL.md', enabled: true }]
  ]
  try { for (const [request, params] of cases) {
    f.calls.length = 0
    await f.service.action(account, cwd, request)
    assert.deepEqual(f.calls[0], { method: request.method, params })
    assert.equal(f.calls.find(c => c.method === 'skills/list')?.params.forceReload, request.method !== 'plugin/read')
    assert.equal(f.calls.find(c => c.method === 'plugin/list')?.params.forceRefetch, request.method !== 'plugin/read')
  } } finally { await f.service.close() }
})
test('missing methods hide only that feature; other errors stay visible and failed actions reject', async () => {
  const f = fixture(method => { if (method === 'hooks/list' || method === 'plugin/install') throw Object.assign(new Error('Method not found'), { code: -32601 }); if (method === 'skills/list' || method === 'marketplace/add') throw new Error('Runtime access error') })
  try {
    const screen = await f.service.list(account, cwd)
    assert.equal(screen.methods.includes('hooks/list'), false); assert.equal(screen.methods.includes('skills/list'), true)
    assert.match(screen.errors.join(), /Runtime access error/)
    const result = await f.service.action(account, cwd, { method: 'plugin/install', plugin })
    assert.equal(result.screen.methods.includes('plugin/install'), false)
    assert.match(result.screen.mutationError ?? '', /plugin\/install.*변경을 적용하지 못했습니다/)
    await assert.rejects(f.service.action(account, cwd, { method: 'marketplace/add', source: 'x' }), /Runtime access error/)
    const before = f.calls.filter(c => c.method === 'hooks/list').length
    await f.service.list(account, cwd); assert.equal(f.calls.filter(c => c.method === 'hooks/list').length, before)
  } finally { await f.service.close() }
})
test('a mutation absent from the schema is reported without being sent', async () => {
  const f = fixture(undefined, undefined, methods.filter(method => method !== 'marketplace/remove'))
  try {
    const { screen } = await f.service.action(account, cwd, { method: 'marketplace/remove', marketplaceName: 'market' })
    assert.ok(!f.calls.some(call => call.method === 'marketplace/remove'))
    assert.ok(!screen.methods.includes('marketplace/remove'))
    assert.match(screen.mutationError ?? '', /marketplace\/remove.*변경을 적용하지 못했습니다/)
  } finally { await f.service.close() }
})

test('skill writes report mismatches and use the returned effective state over a stale list', async () => {
  const f = fixture()
  try {
    const path = 'C:/runtime/SKILL.md'
    const denied = await f.service.action(account, cwd, { method: 'skills/config/write', path, enabled: false })
    assert.equal(denied.screen.skills[0].enabled, true)
    assert.match(denied.screen.mutationError ?? '', /비활성화 요청.*실제 상태는 활성화/)
    const applied = await f.service.action(account, cwd, { method: 'skills/config/write', path, enabled: true })
    assert.equal(applied.screen.skills[0].enabled, true)
    assert.equal(applied.screen.mutationError, undefined)
  } finally { await f.service.close() }
})
test('idle connections close and reopen without affecting other processes', async () => {
  const f = fixture(undefined, 10)
  await f.service.list(account, cwd)
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(f.closed(), 1)
  await f.service.list(account, cwd); assert.equal(f.connections(), 2)
  await f.service.closeAccount(account.id); assert.equal(f.closed(), 2)
  await f.service.close()
})

class PluginServer extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough(); stdin = new PassThrough()
  exitCode: number | null = null; signalCode = null; pid = undefined
  constructor() {
    super()
    this.stdin.on('data', d => {
      for (const line of String(d).split('\n').filter(Boolean)) {
        const m = JSON.parse(line)
        if (m.id !== undefined) this.stdout.write(JSON.stringify({ id: m.id, result: {} }) + '\n')
      }
    })
  }
  kill() { if (this.exitCode === null) { this.exitCode = 0; this.emit('exit', 0) }; return true }
}

for (const event of ['exit', 'error'] as const) test(`app-server ${event} removes cached connection and idle timer`, async () => {
  const servers: PluginServer[] = []
  const adapter = new CodexAdapter(() => { const server = new PluginServer(); servers.push(server); return server as any })
  const service = new CodexPlugins(adapter, undefined, async () => JSON.stringify(methods), 10000)
  try {
    await service.list(account, cwd)
    assert.equal(servers.length, 1)
    if (event === 'exit') { servers[0].exitCode = 1; servers[0].emit('exit', 1) }
    else servers[0].emit('error', new Error('pipe failed'))
    assert.equal((service as any).entries.size, 0)
    assert.equal((service as any).timers.size, 0)
    await service.list(account, cwd)
    assert.equal(servers.length, 2)
    // A later exit from the failed process must not evict its replacement.
    servers[0].emit('exit', 1)
    await service.list(account, cwd)
    assert.equal(servers.length, 2)
  } finally { for (const server of servers) server.kill(); await service.close() }
})

for (const mode of ['account', 'all'] as const) test(`${mode} close continues after a connection fails to close`, async () => {
  const closed: string[] = []
  const service = new CodexPlugins({ connectMcp: async (_acc, project) => ({
    call: async () => ({}),
    close: async () => { closed.push(project); if (project === cwd) throw new Error('close failed') }
  }) }, undefined, async () => JSON.stringify(methods))
  await service.list(account, cwd)
  await service.list(account, 'C:/second-project')
  await service.list({ ...account, id: 'other' }, 'C:/other-project')
  if (mode === 'account') {
    await service.closeAccount(account.id)
    assert.deepEqual(closed.sort(), [cwd, 'C:/second-project'].sort())
    assert.equal((service as any).entries.size, 1)
    assert.equal((service as any).timers.size, 1)
  }
  await service.close()
  assert.deepEqual(closed.sort(), [cwd, 'C:/second-project', 'C:/other-project'].sort())
  assert.equal((service as any).entries.size, 0)
  assert.equal((service as any).timers.size, 0)
})

test('marketplaces without plugins are empty while valid marketplaces remain visible', async () => {
  const service = new CodexPlugins({ connectMcp: async () => ({ close: async () => {}, call: async method =>
    method.startsWith('plugin/') ? { marketplaces: [{ name: 'empty' }, { name: 'valid', plugins: [plugin] }] } : { data: [] }
  }) }, undefined, async () => JSON.stringify(methods))
  try {
    const screen = await service.list(account, cwd)
    assert.equal(screen.available.length, 1)
    assert.equal(screen.installed.length, 1)
    assert.deepEqual(screen.marketplaces.map(m => m.name), ['empty', 'valid'])
  } finally { await service.close() }
})

test('notifications route only to windows of the matching project and carry account and project', () => {
  const received: { window: number; event: any }[] = []
  const registry = new WindowRegistry<any>()
  for (let id = 1; id <= 4; id++) {
    const win = { id, isDestroyed: () => false, webContents: { id, send: (channel: string, event: any) => {
      assert.equal(channel, CODEX_PLUGINS_CHANGED); received.push({ window: id, event })
    } } }
    registry.add(win)
    if (id < 4) registry.setProject(win, id === 3 ? 'other' : 'project', false)
  }
  const source = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
  const callback = source.slice(source.indexOf('(accountId, cwd) => {', source.indexOf('const codexPlugins =')), source.indexOf('\n  const mcp ='))
    .replace(/\)\s*$/, '')
  const notify = new Function('registry', 'mcpCwd', 'CODEX_PLUGINS_CHANGED', `return ${callback}`)(registry,
    (id?: string) => id === 'project' ? cwd : id === 'other' ? 'C:/other-project' : 'C:/workspace', CODEX_PLUGINS_CHANGED)
  notify(account.id, cwd)
  assert.deepEqual(received.map(r => r.window), [1, 2])
  assert.deepEqual(received[0].event, { accountId: account.id, cwd, projectId: 'project' })
  assert.equal(matchesCodexPluginsProject(received[0].event, account.id, 'project'), true)
  assert.equal(matchesCodexPluginsProject(received[0].event, 'other-account', 'project'), false)
  assert.equal(matchesCodexPluginsProject(received[0].event, account.id, 'other'), false)
  received.length = 0
  notify(account.id, 'C:/workspace')
  assert.deepEqual(received.map(r => r.window), [4])
  assert.equal(matchesCodexPluginsProject(received[0].event, account.id), true)
})

test('load and action responses can update state only for the latest live request', async () => {
  const requests = new CodexPluginsRequests()
  let screen = '', detail = '', error = '', busy = true
  const deferred = () => { let resolve!: () => void; return { promise: new Promise<void>(r => { resolve = r }), finish: () => resolve() } }
  const run = async (kind: string, pending: ReturnType<typeof deferred>) => {
    const current = requests.begin()
    await pending.promise
    if (current()) { screen = kind; detail = kind; error = kind; busy = false }
  }
  const oldLoad = deferred(), action = deferred()
  const first = run('load', oldLoad), second = run('action', action)
  action.finish(); await second
  oldLoad.finish(); await first
  assert.deepEqual([screen, detail, error, busy], ['action', 'action', 'action', false])
  const oldAction = deferred(), load = deferred()
  const third = run('old-action', oldAction), fourth = run('new-load', load)
  load.finish(); await fourth; oldAction.finish(); await third
  assert.equal(screen, 'new-load')
  const switched = deferred(), fifth = run('wrong-project', switched)
  requests.cancel(); requests.activate()
  switched.finish(); await fifth
  assert.equal(screen, 'new-load')
  const unmounted = deferred(), sixth = run('unmounted', unmounted)
  requests.cancel(); unmounted.finish(); await sixth
  assert.equal(screen, 'new-load')
  const panel = readFileSync(new URL('../src/renderer/src/components/CodexPluginsPanel.tsx', import.meta.url), 'utf8')
  assert.ok(panel.includes('setScreen(null); setDetail(undefined)'))
  assert.ok(panel.includes('requests.cancel(); unsubscribe()'))
  assert.ok(panel.includes('[accountId, projectId]'))
})

test('experimental initialization fallback stays cached after the rejected connection closes', async () => {
  const servers: PluginServer[] = []
  const adapter = new CodexAdapter(() => {
    const server = new PluginServer()
    if (!servers.length) {
      server.stdin.removeAllListeners('data')
      server.stdin.on('data', d => {
        for (const line of String(d).split('\n').filter(Boolean)) {
          const m = JSON.parse(line)
          if (m.id !== undefined) server.stdout.write(JSON.stringify({ id: m.id, error: { message: 'experimental capability unsupported' } }) + '\n')
        }
      })
    }
    servers.push(server); return server as any
  })
  const service = new CodexPlugins(adapter, undefined, async () => JSON.stringify(methods))
  try {
    await service.list(account, cwd)
    assert.equal(servers.length, 2)
    assert.equal(servers[0].exitCode, 0)
    await service.list(account, cwd)
    assert.equal(servers.length, 2)
    assert.equal((service as any).entries.size, 1)
  } finally { await service.close(); for (const server of servers) server.kill() }
})

test('exit immediately after initialize cannot return a dead connection', async () => {
  let server!: PluginServer
  const adapter = new CodexAdapter(() => {
    server = new PluginServer()
    server.stdin.removeAllListeners('data')
    server.stdin.on('data', d => {
      for (const line of String(d).split('\n').filter(Boolean)) {
        const m = JSON.parse(line)
        if (m.id !== undefined) { server.stdout.write(JSON.stringify({ id: m.id, result: {} }) + '\n'); server.kill() }
      }
    })
    return server as any
  })
  const service = new CodexPlugins(adapter, undefined, async () => JSON.stringify(methods))
  try {
    await assert.rejects(service.list(account, cwd), /Codex process exited/)
    assert.equal((service as any).entries.size, 0)
    assert.equal((service as any).timers.size, 0)
  } finally { await service.close(); server.kill() }
})
