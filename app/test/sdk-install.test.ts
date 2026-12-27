import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installedSdk, localSdk, sdkName, sdkVersion } from '../src/main/sdk/location'
import { sdkRequest } from '../src/main/sdk'

test('SDK version changes require a new download and partial files are ignored', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hanul-sdk-test-'))
  try {
    const directory = join(root, sdkVersion)
    await mkdir(directory)
    await writeFile(join(directory, 'package.json'), JSON.stringify({ name: sdkName, version: sdkVersion, main: 'sdk.mjs' }))
    assert.equal(installedSdk(root), undefined)
    await writeFile(join(directory, 'sdk.mjs'), '')
    assert.ok(installedSdk(root))
    assert.equal(installedSdk(root, '0.0.0'), undefined)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('concurrent requests share consent; failure retries only after approval', async () => {
  let consents = 0, attempts = 0, retries = 0
  const failure = new Error('network error')
  const request = sdkRequest(() => undefined, async () => { consents++; return true }, async () => {
    if (++attempts === 1) throw failure
    return 'sdk'
  }, async error => { assert.equal(error, failure); retries++; return true })
  assert.deepEqual(await Promise.all([request(), request()]), ['sdk', 'sdk'])
  assert.deepEqual([consents, attempts, retries], [1, 2, 1])
  const cancelled = sdkRequest(() => undefined, async () => false, async () => { throw new Error('unexpected install') }, async () => false)
  await assert.rejects(cancelled(), /취소/)
  const refused = sdkRequest(() => undefined, async () => true, async () => { throw failure }, async () => false)
  await assert.rejects(refused(), failure)
})

test('cancelled or failed request is cleared so the next request asks again', async () => {
  let consents = 0, attempts = 0
  const request = sdkRequest(() => undefined, async () => ++consents > 1, async () => { if (++attempts === 1) throw new Error('network'); return 'sdk' }, async () => false)
  await assert.rejects(request(), /취소/)
  await assert.rejects(request(), /network/)
  assert.equal(await request(), 'sdk')
  assert.deepEqual([consents, attempts], [3, 2])
})

test('official session API runs from the standalone SDK package without CLI or peer packages', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hanul-sdk-standalone-'))
  try {
    await cp(dirname(fileURLToPath(localSdk())), join(root, sdkVersion), { recursive: true })
    const sdk: typeof import('@anthropic-ai/claude-agent-sdk') = await import(installedSdk(root)!)
    assert.deepEqual(await sdk.listSessions({ dir: root }), [])
    assert.equal(typeof sdk.getSessionMessages, 'function')
    assert.equal(typeof sdk.tagSession, 'function')
  } finally { await rm(root, { recursive: true, force: true }) }
})
