import './helpers/i18n'
import assert from 'node:assert/strict'
import test from 'node:test'
import { cliAutoUpdateDisabled, updateCli } from '../src/main/cliUpdate'

test('Claude update preference is read from the environment or config', () => {
  assert.equal(cliAutoUpdateDisabled('claude', {}, () => '{"autoUpdates":false}'), true)
  assert.equal(cliAutoUpdateDisabled('claude', { DISABLE_AUTOUPDATER: '1' }, () => '{}'), true)
  assert.equal(cliAutoUpdateDisabled('claude', { DISABLE_AUTOUPDATER: '0' }, () => '{}'), false)
  assert.equal(cliAutoUpdateDisabled('claude', {}, () => { throw new Error('ENOENT') }), false)
  assert.equal(cliAutoUpdateDisabled('codex', { DISABLE_AUTOUPDATER: '1' }, () => '{"autoUpdates":false}'), false)
})

const newer = async () => '2.0.0'
test('only the official update and version commands run for each provider', async () => {
  for (const provider of ['claude', 'codex'] as const) {
    const calls: string[][] = []
    let version = 'codex-cli 1.0.0'
    const result = await updateCli(provider, async (bin, flag) => {
      calls.push([bin, flag])
      if (flag === 'update') version = 'codex-cli 2.0.0'
      return flag === '--version' ? version : ''
    }, () => false, newer)
    assert.deepEqual(calls, [[provider, '--version'], [provider, 'update'], [provider, '--version']])
    assert.deepEqual(result, { status: 'done', version: 'codex-cli 2.0.0' })
  }
})

test('the latest version is reported without asking for a restart', async () => {
  const calls: string[] = []
  assert.deepEqual(await updateCli('codex', async (_provider, flag) => { calls.push(flag); return 'codex-cli 2.0.0' }, () => false, newer),
    { status: 'latest', version: 'codex-cli 2.0.0' })
  assert.deepEqual(calls, ['--version'])
  assert.deepEqual(await updateCli('claude', async (_provider, flag) => flag === 'update' ? 'up to date' : '2.0.0 (Claude Code)', () => false),
    { status: 'latest', version: '2.0.0 (Claude Code)' })
})

test('Codex reports an error when the installed version stays behind npm latest', async () => {
  assert.deepEqual(await updateCli('codex', async (_, flag) => flag === 'update' ? '' : 'codex-cli 1.0.0', () => false, newer),
    { status: 'error', message: 'Codex 업데이트 후에도 버전이 그대로입니다.' })
})

test('disabled and concurrent updates do not start an extra command', async () => {
  const unexpected = async () => { assert.fail('unexpected CLI command') }
  assert.deepEqual(await updateCli('claude', unexpected, () => true), { status: 'disabled' })
  const first = updateCli('codex', async () => '2.0.0', () => false, newer)
  assert.equal((await updateCli('codex', unexpected, () => false, newer)).status, 'error')
  assert.equal((await first).status, 'latest')
})

test('failed commands return a short error and release the update lock', async () => {
  const result = await updateCli('codex', async (_provider, flag) => {
    if (flag === '--version') return '1.0.0'
    throw new Error('Update failed\nPermission denied')
  }, () => false, newer)
  assert.deepEqual(result, { status: 'error', message: 'Update failed Permission denied' })
  assert.equal((await updateCli('codex', async () => '', () => false, newer)).status, 'error')
  assert.equal((await updateCli('codex', async () => '2.0.0', () => false, newer)).status, 'latest')
})
