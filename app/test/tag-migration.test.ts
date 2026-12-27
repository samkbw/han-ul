import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { makeTagExisting, type LegacyLead, type RunTagProcess } from '../src/main/store/tag-migration'

const leads: LegacyLead[] = [
  { home: 'A', sessionId: 'a1', cwd: 'c' }, { home: 'A', sessionId: 'a2', cwd: 'c' }, { home: 'B', sessionId: 'b1', cwd: 'c' }
]
const ok = (stdout: object) => ({ status: 0, stdout: JSON.stringify(stdout), stderr: '' })

test('tagging runs once per account and returns no failures when all succeed', () => {
  const seen: string[] = []
  const failed = makeTagExisting((home, rows) => { seen.push(`${home}:${rows.length}`); return ok({ tagged: rows.length, missing: 0, failed: [] }) })(leads)
  assert.deepEqual(seen.sort(), ['A:2', 'B:1'])
  assert.deepEqual(failed, [])
})

test('per-session failures are returned and other sessions continue', () => {
  const failed = makeTagExisting((home, rows) => ok({ tagged: rows.length, missing: 0, failed: home === 'A' ? [{ sessionId: 'a2', error: 'EACCES' }] : [] }))(leads)
  assert.deepEqual(failed!.map(l => l.sessionId), ['a2'])
})

test('per-account failures (abnormal exit, timeout, bad output, throw) never throw and keep other accounts', () => {
  const cases: (() => ReturnType<RunTagProcess>)[] = [
    () => ({ status: 1, stdout: '', stderr: 'crash' }),
    () => ({ error: new Error('ETIMEDOUT'), status: null, stdout: '', stderr: '' }),
    () => ({ status: 0, stdout: 'not json', stderr: '' }),
    () => { throw new Error('spawn failed') }
  ]
  for (const fail of cases) {
    const failed = makeTagExisting((home, rows) => home === 'A' ? fail() : ok({ tagged: rows.length, missing: 0, failed: [] }))(leads)
    assert.deepEqual(failed!.map(l => l.sessionId), ['a1', 'a2'])
  }
})
