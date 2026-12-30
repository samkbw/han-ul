import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claimSingleInstance, launchQueue, LOCK_NOT_ACQUIRED_EXIT } from '../src/main/singleInstance'

function mockApp(locked: boolean) {
  const calls: string[] = []
  const listeners: ((event: unknown, argv: string[]) => void)[] = []
  return {
    calls, listeners,
    app: {
      requestSingleInstanceLock: () => { calls.push('lock'); return locked },
      exit: (code: number) => calls.push(`exit ${code}`),
      on: (_event: 'second-instance', listener: (event: unknown, argv: string[]) => void) => { listeners.push(listener) }
    }
  }
}

test('second instance quits immediately without registering handlers', () => {
  const m = mockApp(false)
  const logs: string[] = []
  assert.equal(claimSingleInstance(m.app, () => undefined, l => logs.push(l)), false)
  assert.deepEqual(m.calls, ['lock', `exit ${LOCK_NOT_ACQUIRED_EXIT}`])
  assert.equal(m.listeners.length, 0)
  assert.match(logs[0], /single-instance lock not acquired/)
})

test('first instance shows its window when another launch happens', () => {
  const m = mockApp(true)
  let shown = 0
  assert.equal(claimSingleInstance(m.app, () => { shown++ }, () => undefined), true)
  assert.deepEqual(m.calls, ['lock'])
  m.listeners[0]({}, []); m.listeners[0]({}, [])
  assert.equal(shown, 2)
})

test('launch requests received while starting open in order once ready', () => {
  const opened: string[] = []
  const queue = launchQueue(argv => opened.push(argv[0]), () => {})
  queue.request(['a.txt'], ''); queue.request(['b.txt'], '')
  assert.deepEqual(opened, [])
  queue.ready()
  queue.request(['c.txt'], '')
  assert.deepEqual(opened, ['a.txt', 'b.txt', 'c.txt'])
})
