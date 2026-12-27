import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { SpawnPool, type HostFactory } from '../src/main/spawnThreads/pool'
import type { Launch, Reply, Request } from '../src/main/spawnThreads/relay'

const launch = (bin: string): Launch => ({ bin, args: [], env: {} })
function fixture(idle = 20, cap = 32) {
  const hosts: { requests: Request[]; closed: boolean; reply: (reply: Reply) => void; exit: (error: Error) => void }[] = []
  const warnings: string[] = []
  const factory: HostFactory = async (reply, exit) => {
    const host = { requests: [] as Request[], closed: false, reply, exit }; hosts.push(host)
    return {
      send: request => {
        host.requests.push(request)
        if (request.type === 'shutdown') { host.closed = true; reply({ id: 0, type: 'stopped' }) }
      },
      close: async () => undefined
    }
  }
  const pool = new SpawnPool(factory, () => undefined, message => warnings.push(message), idle, cap)
  return { pool, hosts, warnings }
}
const flush = async () => { await delay(0) }

test('two slow CreateProcess calls do not delay a third fast spawn', async () => {
  const f = fixture()
  try {
    f.pool.warm()
    const children = ['slow1', 'slow2', 'fast'].map(bin => f.pool.spawn(launch(bin)))
    await flush()
    assert.equal(f.hosts.length, 3)
    const order: number[] = []
    children.forEach((child, index) => child.on('spawn', () => order.push(index)))
    const request = f.hosts[2].requests[0]
    f.hosts[2].reply({ id: request.id, type: 'launched', duration: 1 })
    f.hosts[2].reply({ id: request.id, type: 'spawn', pid: 3 })
    assert.deepEqual(order, [2])
    for (const index of [0, 1]) {
      const request = f.hosts[index].requests[0]
      f.hosts[index].reply({ id: request.id, type: 'launched', duration: 2000 })
      f.hosts[index].reply({ id: request.id, type: 'spawn', pid: index + 1 })
    }
    assert.deepEqual(order, [2, 0, 1])
  } finally { await f.pool.stop() }
})

test('a host is reusable after CreateProcess while its first child still lives; relay stays with owner', async () => {
  const f = fixture()
  try {
    const first = f.pool.spawn(launch('first'))
    await flush()
    f.hosts[0].reply({ id: first.id, type: 'launched' })
    const second = f.pool.spawn(launch('second'))
    await flush()
    assert.equal(f.hosts.length, 1)
    assert.deepEqual(f.hosts[0].requests.map(r => r.id), [first.id, second.id])
    first.kill(); await flush()
    assert.equal(f.hosts[0].requests.at(-1)?.type, 'kill')
    assert.equal(f.hosts[0].requests.at(-1)?.id, first.id)
  } finally { await f.pool.stop() }
})

test('idle extra hosts close, live child owners stay, and one warm host remains', async () => {
  const f = fixture()
  try {
    const children = [f.pool.spawn(launch('one')), f.pool.spawn(launch('two'))]
    await flush()
    f.hosts.forEach((host, i) => host.reply({ id: children[i].id, type: 'launched' }))
    await delay(40)
    assert.ok(f.hosts.every(host => !host.closed), 'never close live child owners')
    f.hosts.forEach((host, i) => host.reply({ id: children[i].id, type: 'close', code: 0, signal: null }))
    await delay(50)
    assert.equal(f.hosts.filter(host => host.closed).length, 1)
    f.pool.spawn(launch('reuse'))
    await flush()
    assert.equal(f.hosts.length, 2)
  } finally { await f.pool.stop() }
  assert.ok(f.hosts.every(host => host.closed))
})

test('safety cap logs and queues until a host finishes its creation call', async () => {
  const f = fixture(20, 1)
  try {
    const first = f.pool.spawn(launch('one'))
    const second = f.pool.spawn(launch('two'))
    await flush()
    assert.equal(f.hosts.length, 1)
    assert.match(f.warnings[0], /safety cap hit/)
    f.hosts[0].reply({ id: first.id, type: 'launched' })
    await flush()
    assert.equal(f.hosts[0].requests[1].id, second.id)
  } finally { await f.pool.stop() }
})

test('a failed host only fails its own children', async () => {
  const f = fixture()
  try {
    const first = f.pool.spawn(launch('one')), second = f.pool.spawn(launch('two'))
    let failures = 0
    first.on('error', () => failures++)
    second.on('error', () => { throw new Error('wrong owner failed') })
    await flush()
    f.hosts[0].exit(new Error('host failed'))
    await first.terminated
    assert.equal(failures, 1)
    const spawned = once(second, 'spawn')
    f.hosts[1].reply({ id: second.id, type: 'spawn', pid: 2 })
    await spawned
  } finally { await f.pool.stop() }
})

test('startup lag logs only increasing rounded maxima and one final summary', () => {
  const source = readFileSync('src/main/index.ts', 'utf8')
  const fragment = source.slice(source.indexOf('const startupStarted'), source.indexOf('// 개발'))
    .replace(/: void/g, '')
  let now = 0
  let tick!: () => void
  const messages: string[] = []
  const context = { performance: { now: () => now }, log: { info: (_: string, text: string) => messages.push(text) },
    setInterval: (callback: () => void) => { tick = callback; return { unref() {} } }, clearInterval() {},
    setTimeout: () => ({ unref() {} }), app: { isPackaged: false }, process: { argv: [] } }
  runInNewContext(fragment + '\nglobalThis.finish = finishLoopMonitor', context)
  for (const value of [50, 100, 170, 220, 270, 350, 400]) { now = value; tick() }
  ;(context as any).finish(); (context as any).finish()
  assert.deepEqual(messages, ['main-loop max lag=20ms', 'main-loop max lag=30ms', 'main-loop max lag=30ms final'])
})
