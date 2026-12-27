import './helpers/i18n'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { preparePreviewFile } from '../src/main/browser/openResult'
import type { ResolvedFile } from '../src/shared/ipc-types'

test('대화 링크 메뉴는 파일 종류와 모드에 따른 기본 열기와 다른 방법을 제공한다', async () => {
  // 메뉴 로직은 렌더러와 같은 TS 설정으로 불러오되, 테스트에서 실제 IPC는 실행하지 않는다.
  const module = new URL('../src/renderer/src/components/LinkMenu.tsx', import.meta.url)
  Object.defineProperty(globalThis, 'window', { value: { api: {} }, configurable: true })
  try {
    const { linkActions } = await import(module.href)
    const local = (relPath: string): ResolvedFile => ({ absolutePath: path.resolve(relPath), relPath, outside: false, isDirectory: false })
    const file = local('file.txt')
    const markdown: ResolvedFile = { ...local('readme.md'), previewFormat: 'markdown' }
    const html: ResolvedFile = { ...local('page.html'), previewFormat: 'web' }
    const image: ResolvedFile = { ...local('image.png'), previewFormat: 'web', outside: true }
    const directory = { ...file, isDirectory: true }
    assert.deepEqual(linkActions(markdown, true), ['preview', 'editor', 'app', 'reveal'])
    assert.deepEqual(linkActions(html, true), ['preview', 'editor', 'app', 'reveal'])
    assert.deepEqual(linkActions(image, true), ['preview', 'app', 'reveal'])
    assert.deepEqual(linkActions(file, true), ['editor', 'app', 'reveal'])
    assert.deepEqual(linkActions(null, true), ['browser', 'external', 'copy'])
    for (const advanced of [false, true]) assert.deepEqual(linkActions(directory, advanced), ['explorer'])
    for (const entry of [file, markdown, html, image]) assert.deepEqual(linkActions(entry, false), ['app', 'reveal'])
    assert.deepEqual(linkActions(null, false), ['external', 'copy'])
  } finally {
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('대화 링크에서 쓰는 기존 Preview 판정은 프로젝트 밖 사진과 추가 지원 미디어를 포함한다', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'hanul-links-'))
  try {
    const root = path.join(base, 'project')
    const image = path.join(base, 'image.png')
    await mkdir(root)
    await Promise.all([writeFile(image, ''), writeFile(path.join(root, 'audio.ogg'), ''), writeFile(path.join(root, 'file.txt'), '')])
    assert.deepEqual(await preparePreviewFile(root, image, async () => 'image/png'), {
      path: image.split(path.sep).join('/'), outside: true, format: 'web'
    })
    assert.deepEqual(await preparePreviewFile(root, 'audio.ogg', async () => 'audio/ogg'), { path: 'audio.ogg', outside: false, format: 'web' })
    await assert.rejects(preparePreviewFile(root, 'file.txt', async () => 'text/plain'), /지원하지 않는 파일/)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
