import './helpers/i18n'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { EDITOR_CONFIRM_BYTES, readEditorChunk, writeText } from '../src/main/projects/files'
import { PathEscapeError } from '../src/main/projects/paths'

const MiB = 1024 * 1024

async function project(t: TestContext): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'hanul-project-files-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('편집기는 5MiB 초과 파일의 청크 경계에 걸친 UTF-8을 읽고 전체 내용을 저장할 수 있다', async t => {
  const root = await project(t)
  const name = 'large.txt'
  const text = '\uFEFF' + 'x'.repeat(MiB - 4) + '한😀\r\n' + 'x'.repeat(5 * MiB)
  await writeText(root, name, text)
  const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true })
  const parts: string[] = []
  const size = Buffer.byteLength(text)
  let version: string | undefined
  for (let offset = 0; offset < size;) {
    const chunk = await readEditorChunk(root, name, false, offset, version)
    version = chunk.version
    assert.equal(chunk.size, size)
    assert.ok(chunk.bytes)
    assert.equal(chunk.bytes.length, Math.min(MiB, size - offset))
    offset += chunk.bytes.length
    parts.push(decoder.decode(chunk.bytes, { stream: offset < size }))
  }
  assert.equal(parts.join(''), text)
  const edited = parts.join('').replace('한😀', '글😀')
  await writeText(root, name, edited)
  assert.equal(await readFile(path.join(root, name), 'utf8'), edited)
})

test('50MiB까지 바로 읽고, 초과하면 버전 확인 뒤에만 첫 청크를 보낸다', async t => {
  const root = await project(t)
  const filename = path.join(root, 'large.txt')
  await writeFile(filename, 'start')
  await truncate(filename, EDITOR_CONFIRM_BYTES)
  assert.equal((await readEditorChunk(root, 'large.txt', false, 0)).bytes?.length, MiB)
  await truncate(filename, EDITOR_CONFIRM_BYTES + 1)
  const preview = await readEditorChunk(root, 'large.txt', false, 0)
  assert.equal(preview.size, EDITOR_CONFIRM_BYTES + 1)
  assert.equal(preview.bytes, null)
  const first = await readEditorChunk(root, 'large.txt', false, 0, preview.version)
  assert.equal(new TextDecoder().decode(first.bytes?.subarray(0, 5)), 'start')
  await truncate(filename, EDITOR_CONFIRM_BYTES + 2)
  await assert.rejects(readEditorChunk(root, 'large.txt', false, MiB, preview.version), /파일이 바뀌었습니다/)
})

test('편집기 청크는 바이너리 바이트와 빈 파일을 구분하고 경로 허용을 지킨다', async t => {
  const root = await project(t)
  const outside = await project(t)
  const filename = path.join(outside, 'binary')
  await writeFile(filename, Uint8Array.of(0x80, 0x00, 0xff))
  await assert.rejects(readEditorChunk(root, filename, false, 0), PathEscapeError)
  assert.deepEqual((await readEditorChunk(root, filename, true, 0)).bytes, Uint8Array.of(0x80, 0x00, 0xff))
  await writeFile(path.join(root, 'empty'), '')
  assert.deepEqual((await readEditorChunk(root, 'empty', false, 0)).bytes, new Uint8Array())
  await assert.rejects(readEditorChunk(root, '.', false, 0), /일반 파일/)
  await assert.rejects(readEditorChunk(root, 'empty', false, -1), /위치/)
  await assert.rejects(readEditorChunk(root, 'empty', false, 1), /위치/)
})
