import './helpers/i18n'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { AsyncLocalStorage } from 'node:async_hooks'
import { test } from 'node:test'
import { RelayChild, type Request } from '../src/main/spawnThreads/relay'
import { killChild, lines } from '../src/main/adapters/process'

function fakeHost() {
  const requests: Request[] = []
  const child = new RelayChild(7, request => requests.push(request))
  child.stdin.on('error', () => undefined)
  const reply = (type: string, fields: Record<string, unknown> = {}) => child.receive({ id: 7, type, ...fields })
  return { child, requests, reply }
}

test('relay exposes pid at spawn, ordered writable acknowledgements and final', async () => {
  const { child, requests, reply } = fakeHost()
  assert.equal(child.pid, undefined)
  const spawned = once(child, 'spawn')
  reply('spawn', { pid: 1234 })
  await spawned
  assert.equal(child.pid, 1234)
  const acknowledged: string[] = []
  child.stdin.write('한글', () => acknowledged.push('first'))
  child.stdin.write(Buffer.from([0, 255]), () => acknowledged.push('second'))
  child.stdin.end()
  assert.equal(requests.length, 1, 'only one write is in flight')
  assert.equal(Buffer.from(requests[0].data, 'base64').toString(), '한글')
  reply('ack', { seq: requests[0].seq })
  assert.equal(requests[1].type, 'write')
  assert.deepEqual(Buffer.from(requests[1].data, 'base64'), Buffer.from([0, 255]))
  reply('ack', { seq: requests[1].seq })
  assert.equal(requests[2].type, 'end')
  const finished = once(child.stdin, 'finish')
  reply('ack', { seq: requests[2].seq })
  await finished
  assert.deepEqual(acknowledged, ['first', 'second'])
})

test('relay delivers binary stdout and stderr, exit before close, and stream EOF', async () => {
  const { child, reply } = fakeHost()
  const output: Buffer[] = [], errors: Buffer[] = [], events: unknown[] = []
  child.stdout.on('data', chunk => output.push(chunk))
  child.stderr.on('data', chunk => errors.push(chunk))
  child.on('exit', (code, signal) => events.push(['exit', code, signal]))
  child.on('close', (code, signal) => events.push(['close', code, signal]))
  const end = Promise.all([once(child.stdout, 'end'), once(child.stderr, 'end')])
  const bytes = Buffer.from('사과 🍎')
  reply('data', { stream: 'stdout', data: bytes.subarray(0, 2).toString('base64') })
  reply('data', { stream: 'stdout', data: bytes.subarray(2).toString('base64') })
  reply('data', { stream: 'stderr', data: Buffer.from('warning').toString('base64') })
  reply('exit', { code: 4, signal: null })
  assert.equal(child.exitCode, 4)
  reply('end', { stream: 'stdout' }); reply('end', { stream: 'stderr' })
  reply('close', { code: 4, signal: null })
  await end
  assert.equal(Buffer.concat(output).toString(), '사과 🍎')
  assert.equal(Buffer.concat(errors).toString(), 'warning')
  assert.deepEqual(events, [['exit', 4, null], ['close', 4, null]])
})

test('relay propagates readable backpressure to the host and resumes on read', () => {
  const { child, requests, reply } = fakeHost()
  reply('data', { stream: 'stdout', data: Buffer.alloc(1024 * 1024).toString('base64') })
  assert.ok(requests.some(request => request.type === 'pause' && request.stream === 'stdout'))
  child.stdout.read()
  assert.ok(requests.some(request => request.type === 'resume' && request.stream === 'stdout'))
})

test('killChild sends tree kill even before pid arrives and waits for host acknowledgement', async () => {
  const { child, requests, reply } = fakeHost()
  let done = false
  const killing = killChild(child.asChild()).then(() => { done = true })
  assert.equal(requests[0].type, 'kill')
  assert.equal(child.killed, true)
  await Promise.resolve()
  assert.equal(done, false)
  reply('killed')
  await killing
  assert.equal(done, true)
})

test('relay preserves spawn errors, settles pending writes, and closes only once', async () => {
  const { child, reply } = fakeHost()
  let seen: NodeJS.ErrnoException | undefined
  let closes = 0
  child.on('error', error => { seen = error })
  child.on('close', () => closes++)
  reply('error', { error: 'missing executable', code: 'ENOENT' })
  assert.equal(seen?.code, 'ENOENT')
  let writeError: Error | null | undefined
  child.stdin.write('pending', error => { writeError = error })
  reply('close', { code: -4058, signal: null })
  reply('close', { code: -4058, signal: null })
  await child.terminated
  assert.ok(writeError)
  assert.equal(closes, 1)
  assert.equal(child.stdin.destroyed, true)
})

test('host failure emits an error and completes every pending child lifecycle', async () => {
  const { child } = fakeHost()
  const events: string[] = []
  child.on('error', error => { assert.match(error.message, /host stopped/); events.push('error') })
  child.on('exit', () => events.push('exit'))
  child.on('close', () => events.push('close'))
  child.fail(new Error('host stopped'))
  child.fail(new Error('host stopped'))
  await child.terminated
  assert.deepEqual(events, ['error', 'exit', 'close'])
})

test('host replies preserve the caller context for timing and output events', async () => {
  const storage = new AsyncLocalStorage<string>()
  const { child, reply } = storage.run('turn-timing', fakeHost)
  const contexts: (string | undefined)[] = []
  child.on('spawn', () => contexts.push(storage.getStore()))
  storage.run('turn-timing', () => lines(child.asChild(), () => contexts.push(storage.getStore())))
  reply('spawn', { pid: 1234 })
  const data = once(child.stdout, 'data')
  reply('data', { stream: 'stdout', data: Buffer.from('{}\n').toString('base64') })
  await data
  assert.deepEqual(contexts, ['turn-timing', 'turn-timing'])
})
