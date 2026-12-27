import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { join } from 'node:path'
import { SpawnPool } from '../src/main/spawnThreads/pool'
import { threadFactory } from '../src/main/spawnThreads/client'

// Real worker threads (the TypeScript worker runs through tsx) spawning real node children.
const script = join(__dirname, '../src/main/spawnThreads/worker.ts')
const node = (code: string) => ({ bin: 'node', args: ['-e', code], env: process.env })
const T = { timeout: 90_000 }
const pool = () => new SpawnPool(threadFactory(script, ['--import', 'tsx']), () => undefined, () => undefined, 50)

test('worker-thread relay: stdout, stdin, exit code and close', T, async () => {
  const p = pool()
  try {
    const child = p.spawn(node("process.stdin.on('data', d => process.stdout.write('echo:' + d)); process.stdin.on('end', () => process.exit(5))")).asChild()
    let out = ''
    child.stdout.on('data', d => { out += d })
    await once(child, 'spawn')
    assert.ok(child.pid! > 0)
    child.stdin.end('hi')
    const [code] = await once(child, 'exit')
    await once(child, 'close')
    assert.equal(code, 5)
    assert.equal(out, 'echo:hi')
  } finally { await p.stop() }
})

test('worker-thread spawns run concurrently: a fast child is not held behind two slow ones', T, async () => {
  const p = pool()
  try {
    const finished: string[] = []
    const run = (name: string, ms: number) => {
      const child = p.spawn(node(`setTimeout(() => {}, ${ms})`)).asChild()
      return once(child, 'close').then(() => { finished.push(name) })
    }
    await Promise.all([run('slow1', 8000), run('slow2', 8000), run('fast', 0)])
    // Ordering only (no absolute time): the fast child closes before both slow ones.
    assert.equal(finished[0], 'fast')
  } finally { await p.stop() }
})

test('a short child closes although long-lived children are spawned at the same time on other threads', T, async () => {
  // Regression: overlapping CreateProcess calls on different threads leaked the short child's inheritable pipe
  // ends into a long-lived sibling, so 'close' only came when the sibling ended (claude auth status → logged_out).
  const p = pool()
  try {
    const events: string[] = []
    const long = Array.from({ length: 6 }, (_, i) => {
      const child = p.spawn(node('setInterval(() => {}, 1000)')).asChild()
      child.once('exit', () => events.push(`long${i}-exit`))
      return child
    })
    const short = p.spawn(node("process.stdout.write('ok')")).asChild()
    let timer!: ReturnType<typeof setTimeout>
    await Promise.race([once(short, 'close').then(() => events.push('short-close')),
      new Promise(resolve => { timer = setTimeout(resolve, 30000) })])
    clearTimeout(timer)
    for (const child of long) child.kill()
    await Promise.all(long.map(child => once(child, 'close')))
    assert.equal(events[0], 'short-close')
  } finally { await p.stop() }
})

test('kill tree-kills a worker-owned child and stop leaves no threads', T, async () => {
  const p = pool()
  const child = p.spawn(node('setInterval(() => {}, 1000)')).asChild()
  await once(child, 'spawn')
  const closed = once(child, 'close')
  child.kill()
  await closed
  assert.notEqual(child.exitCode, 0)
  await p.stop()
})

for (const script of [join(__dirname, 'missing-worker.js'), new URL('data:text/javascript,process.exit(1)')]) {
  test(`startup failure falls back without failing children: ${script}`, T, async () => {
    const p = new SpawnPool(threadFactory(script as string), () => undefined, () => undefined)
    try {
      const child = p.spawn(node('setInterval(() => {}, 1000)')).asChild()
      await once(child, 'spawn')
      const pid = child.pid!
      const closed = once(child, 'close')
      await p.stop()
      await closed
      assert.throws(() => process.kill(pid, 0))
    } finally { await p.stop() }
  })
}
