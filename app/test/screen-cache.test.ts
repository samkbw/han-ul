import './helpers/i18n'
import test from 'node:test'
import assert from 'node:assert/strict'
import { ScreenCache } from '../src/main/screenCache'
import { CodexPlugins } from '../src/main/codexPlugins'

const account = { id: 'fake', provider: 'codex' as const, name: 'fake', home: 'fake' }
const cwd = 'fake-project'
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function fixture() {
  const calls: boolean[] = []
  const first = deferred<string>()
  let name = 'fresh'
  const service = new CodexPlugins({ connectMcp: async () => ({
    close: async () => {},
    call: async (method, params) => {
      if (method === 'marketplace/add') { name = 'added'; return {} }
      if (method !== 'plugin/list') return {}
      calls.push((params as { forceRefetch: boolean }).forceRefetch)
      if (name === 'failure') throw new Error('offline')
      return { marketplaces: [{ name: calls.length === 1 ? await first.promise : name, plugins: [] }] }
    }
  }) }, undefined, async () => JSON.stringify(['plugin/list', 'marketplace/add']))
  return { service, calls, first, fail: () => { name = 'failure' }, peek: () => service.screens.peek(account, cwd)?.marketplaces[0].name }
}

test('closed panel leaves the main request running and a new instance has no saved data', async () => {
  const f = fixture()
  try {
    const pending = f.service.list(account, cwd)
    f.first.resolve('closed')
    await pending
    assert.equal(f.peek(), 'closed')
    assert.equal(fixture().peek(), undefined)
  } finally { await f.service.close() }
})

test('reopening sees the previous list until refresh completes', async () => {
  const f = fixture()
  try {
    f.first.resolve('saved')
    await f.service.list(account, cwd)
    const next = f.service.list(account, cwd)
    assert.equal(f.peek(), 'saved')
    await next
    assert.equal(f.peek(), 'fresh')
  } finally { await f.service.close() }
})

test('same reads join while a forced refresh starts independently and wins', async () => {
  const f = fixture()
  try {
    const first = f.service.list(account, cwd)
    assert.equal(f.service.list(account, cwd), first)
    await f.service.list(account, cwd, true)
    f.first.resolve('old')
    await first
    assert.deepEqual(f.calls, [false, true])
    assert.equal(f.peek(), 'fresh')
  } finally { await f.service.close() }
})

test('provider, account, cwd, query type and available flag isolate requests', async () => {
  const cache = new ScreenCache<{ id: number }>('plugins')
  let count = 0
  const load = async () => saved(++count)
  const claude = { ...account, provider: 'claude' as const }
  await Promise.all([cache.read(account, cwd, load), cache.read(claude, cwd, load),
    cache.read(claude, cwd, load, { available: true }), cache.read(account, 'other', load),
    cache.read({ ...account, id: 'other' }, cwd, load), new ScreenCache('mcp').read(account, cwd, load)])
  assert.equal(count, 6)
})

test('mutation publishes the refreshed list even when a pre-change read finishes last', async () => {
  const f = fixture()
  try {
    const old = f.service.list(account, cwd)
    await f.service.action(account, cwd, { method: 'marketplace/add', source: 'fake' })
    f.first.resolve('old')
    await old
    assert.equal(f.peek(), 'added')
  } finally { await f.service.close() }
})

test('partial and rejected reads report errors without replacing the last success', async () => {
  const f = fixture()
  try {
    f.first.resolve('saved')
    await f.service.list(account, cwd)
    f.fail()
    const result = await f.service.list(account, cwd)
    assert.match(result.errors.join(), /offline/)
    assert.equal(result.marketplaces[0].name, 'saved')
    await assert.rejects(f.service.screens.read(account, cwd, async () => { throw new Error('closed') }), /closed/)
    assert.equal(f.peek(), 'saved')
    assert.deepEqual(f.service.screens.peek(account, cwd)?.errors, [])
  } finally { await f.service.close() }
})

function saved(id: number) { return { view: { id }, saved: { id } } }

test('account invalidation drops saved and pending results only for that account', async () => {
  const cache = new ScreenCache<{ id: number }>('test')
  const other = { ...account, id: 'other' }
  await cache.read(account, cwd, async () => saved(1))
  await cache.read(other, cwd, async () => saved(2))
  const pending = cache.read(account, cwd, async () => saved(3))
  cache.clear(account.id)
  await pending
  assert.equal(cache.peek(account, cwd), null)
  assert.equal(cache.peek(other, cwd)?.id, 2)
})

test('catalog diagnostics survive uninstall and a failed catalog keeps only that section', async () => {
  let installed = true, offline = false
  const service = new CodexPlugins({ connectMcp: async () => ({
    close: async () => {},
    call: async method => {
      if (method === 'plugin/uninstall') { installed = false; return {} }
      if (method === 'plugin/list' && offline) throw new Error('offline')
      return { marketplaces: [{ name: 'market', plugins: installed ? [{ id: 'p', installed }] : [] }], marketplaceLoadErrors: ['bad source'] }
    }
  }) }, undefined, async () => JSON.stringify(['plugin/installed', 'plugin/list', 'plugin/uninstall']))
  try {
    await service.list(account, cwd)
    assert.equal(service.screens.peek(account, cwd)?.installed.length, 1)
    offline = true
    const { screen } = await service.action(account, cwd, { method: 'plugin/uninstall', pluginId: 'p' })
    assert.match(screen.errors.join(), /offline/)
    const cached = service.screens.peek(account, cwd)!
    assert.equal(cached.installed.length, 0)
    assert.equal(cached.available.length, 1)
    assert.match(cached.errors.join(), /bad source/)
    assert.doesNotMatch(cached.errors.join(), /offline/)
  } finally { await service.close() }
})
