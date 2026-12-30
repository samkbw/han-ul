import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CopyTracker, restoredSource } from '../src/renderer/src/workspace/workingCopies'

test('normal exit bypasses the delay and coalesces changes during a write', async () => {
  const recorded: number[] = []
  let version = 0
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  const tracker = new CopyTracker(async () => {
    recorded.push(version)
    await gate
  }, error => { throw error })
  for (version = 1; version <= 3; version++) tracker.change()
  assert.deepEqual(recorded, [])
  const flush = tracker.flush()
  version = 5
  tracker.change()
  version = 6
  tracker.change()
  finish()
  await flush
  assert.deepEqual(recorded, [4, 6])
  assert.equal(tracker.pending, false)
})

test('edit resets one second schedule and undo removes the copy immediately', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let count = 0
  const tracker = new CopyTracker(async () => { count++ }, error => { throw error })
  tracker.change()
  context.mock.timers.tick(999)
  tracker.change()
  context.mock.timers.tick(999)
  assert.equal(count, 0)
  context.mock.timers.tick(1)
  assert.equal(count, 1)
  await tracker.flush()
  tracker.change(true)
  await tracker.flush()
  assert.equal(count, 2)
})

test('failed backup stays pending for an explicit close request', async () => {
  let failed = true
  const tracker = new CopyTracker(async () => { if (failed) throw new Error('blocked') }, error => { throw error })
  tracker.change()
  await assert.rejects(tracker.flush(), /blocked/)
  assert.equal(tracker.pending, true)
  failed = false
  await tracker.flush()
  assert.equal(tracker.pending, false)
})

test('unchanged disk supplies undo baseline, changed or missing source preserves the copy and BOM', () => {
  const copy = { projectId: 'p', copyId: 'copy', modelId: 'm', relPath: 'C:/outside.txt',
    outside: true, role: 'main', baseVersion: 'v1', bom: true, eol: '\r\n' }
  const disk = { text: 'original', version: 'v1' }
  const body = 'edited\r\n'
  assert.deepEqual(restoredSource(copy, body, disk), { text: 'original', notice: null })
  disk.version = 'v2'
  assert.deepEqual(restoredSource(copy, body, disk), { text: '\uFEFF' + body, notice: 'changed' })
  assert.deepEqual(restoredSource(copy, '', undefined, true), { text: '\uFEFF', notice: 'deleted' })
  assert.equal(restoredSource(copy, body).notice, 'changed')
  assert.equal(copy.baseVersion, 'v1')
})

test('save finishing after another edit records the new base and renamed path', async () => {
  const state = { text: 'a', base: 'v1', path: 'a.txt' }
  const writes: typeof state[] = []
  const tracker = new CopyTracker(async () => { writes.push({ ...state }) }, error => { throw error })
  tracker.change()
  state.text += 'b'
  tracker.change()
  state.base = 'v2'
  state.path = 'b.txt'
  tracker.change(true)
  await tracker.flush()
  assert.deepEqual(writes, [{ text: 'ab', base: 'v2', path: 'b.txt' }])
})
