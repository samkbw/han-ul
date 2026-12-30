import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile } from 'node:fs/promises'
import { WorkingCopies } from '../src/main/store/workingCopies'
import { EDITOR_CHUNK_BYTES, type Api, type CopyHeader } from '../src/shared/ipc-types'
import { readCopy, writeCopy } from '../src/renderer/src/workspace/workingCopies'

test('atomic UTF-8 working copies, interrupted writes and separate window leases', async () => {
  await mkdir('.tmp-test/hot-exit', { recursive: true })
  const root = await mkdtemp('.tmp-test/hot-exit/store-')
  const store = new WorkingCopies(root)
  const a = {}, b = {}
  const projectId = '../project'
  const h: CopyHeader = { projectId, copyId: '', modelId: 'model', relPath: 'a.txt', outside: false, role: 'main',
    baseVersion: 'v1', eol: '\r\n', bom: true }
  let currentOwner = a
  const api = { invoke(channel: string, ...args: unknown[]) {
    const fn = store[channel.slice(5) as 'begin' | 'append' | 'commit' | 'read'] as Function
    return fn.call(store, currentOwner, ...args)
  } } as Api
  await writeCopy(api, h, { read: () => null })
  assert.equal(await readCopy(api, h.copyId), '')
  const parts = ['a'.repeat(EDITOR_CHUNK_BYTES - 1), '\ud83d', '\ude03\r\n한글', '가'.repeat(EDITOR_CHUNK_BYTES)]
  const text = parts.join('')
  await writeCopy(api, h, { read: () => parts.shift() ?? null })
  const folder = root + '/' + Buffer.from(projectId).toString('base64url')
  assert.deepEqual(await readdir(folder), [h.copyId])
  assert.equal((await readFile(folder + '/' + h.copyId, 'utf8')).split('\n')[0], JSON.stringify(h))
  await store.begin(a, h)
  await assert.rejects(store.append(a, h.copyId, new Uint8Array(EDITOR_CHUNK_BYTES + 1)))
  assert.deepEqual(await store.list(b, projectId, 'main'), [])
  await assert.rejects(store.remove(b, h.copyId))
  const other = await store.begin(b, { ...h, copyId: '', role: 'mini' })
  await store.commit(b, other)
  store.release(a)
  store.release(b)
  const mini = {}, room = {}, restored = {}
  assert.deepEqual((await store.list(mini, projectId, 'mini')).map(copy => copy.copyId), [other])
  assert.deepEqual(await store.list(room, projectId, 'room:1'), [])
  assert.deepEqual((await store.list(restored, projectId, 'main')).map(copy => copy.copyId), [h.copyId])
  store.release(mini)
  assert.deepEqual(new Set((await store.list(restored, projectId, 'main')).map(copy => copy.copyId)), new Set([other, h.copyId]))
  currentOwner = restored
  assert.equal(await readCopy(api, h.copyId), text)
  await store.remove(restored, h.copyId)
  assert.deepEqual((await store.list(restored, projectId, 'main')).map(copy => copy.copyId), [other])
})
