import './helpers/i18n'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import type { ResultTarget } from '../src/shared/ipc-types'
import { openProjectResult, preparePreviewFile } from '../src/main/browser/openResult'
import { browserUrl, targetUrl } from '../src/shared/browserUrl'
import { FILE_PREVIEW_ID } from '../src/renderer/src/preview/files'
import { initialWorkspace, workspaceReducer } from '../src/renderer/src/workspace/store'

test('a result opens in the advanced project window and waits for the actual tab ID', async () => {
  const calls: unknown[] = []
  const result = await openProjectResult('open_url', 'C:\\한울 결과\\100% #1.html', false, 'p', {
    windows: [{ id: 1, advanced: false }, { id: 7, advanced: true }],
    advanced: win => win.advanced,
    preview: async (_, file) => ({ format: 'web', path: file, outside: true }),
    external: async () => assert.fail('unexpected external browser'),
    open: async (win, target) => { calls.push(win.id, target); return 'existing-tab' }
  })
  const url = 'file:///C:/%ED%95%9C%EC%9A%B8%20%EA%B2%B0%EA%B3%BC/100%25%20%231.html'
  const target = { kind: 'preview', path: path.resolve('C:/한울 결과/100% #1.html'), outside: true, format: 'web' }
  assert.deepEqual(calls, [7, target])
  assert.deepEqual(result, { opened: true, ...target, projectId: 'p', windowId: 7, tabId: 'existing-tab' })
  assert.equal(targetUrl('C:/한울 결과/100% #1.html'), url)
  assert.throws(() => browserUrl(url))
})

test('basic mode and missing project windows return guidance without opening anything', async () => {
  const unavailable = async () => assert.fail('unexpected open')
  const ports = { windows: [{ id: 1 }], advanced: () => false, preview: unavailable, external: unavailable, open: unavailable }
  for (const tool of ['open_url', 'open_preview'] as const) {
    assert.deepEqual(await openProjectResult(tool, 'result.md', false, 'p', ports), {
      opened: false, reason: 'advanced_mode_required', message: '고급 모드에서 볼 수 있습니다.'
    })
    const noWindow = await openProjectResult(tool, 'result.md', false, 'p', { ...ports, windows: [] })
    assert.equal(noWindow.opened, false)
    assert.equal(noWindow.reason, 'project_window_missing')
  }
  const calls: string[] = []
  await assert.rejects(openProjectResult('open_url', 'file:///C:/calc.exe', true, 'p', ports), /http/i)
  const explicit = await openProjectResult('open_url', 'https://example.test', true, 'p', {
    ...ports, external: async url => { calls.push(url) }
  })
  assert.deepEqual(calls, ['https://example.test/'])
  assert.deepEqual(explicit, { opened: true, kind: 'external', url: 'https://example.test/' })
})

test('relative Markdown and outside media open in the same Preview tab', async () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'hanul-open-result-'))
  try {
    const root = path.join(temp, 'project')
    mkdirSync(root)
    const photo = path.join(temp, '결과 사진.png')
    const pdf = path.join(temp, '결과 문서.pdf')
    for (const file of [photo, pdf, path.join(root, '결과.md'), path.join(root, '결과.html'), path.join(root, 'raw.bin')]) writeFileSync(file, '')
    const preview = (_: { id: number }, file: string) => preparePreviewFile(root, file, async absolute =>
      absolute.endsWith('.png') ? 'image/png' : absolute.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream')
    let state = initialWorkspace()
    const ports = {
      windows: [{ id: 1 }], advanced: () => true, preview,
      external: async () => assert.fail('unexpected external browser'),
      open: async (_: { id: number }, target: ResultTarget) => {
        assert.equal(target.kind, 'preview')
        state = workspaceReducer(state, { type: 'showPreview', tab: { key: target.path, title: target.path, state: { format: target.format } } })
        return state.tabs[FILE_PREVIEW_ID].id
      }
    }
    for (const [tool, input, format, outside] of [
      ['open_preview', '결과.md', 'markdown', false], ['open_url', path.join(root, '결과.md'), 'markdown', false],
      ['open_preview', '결과.html', 'web', false], ['open_preview', photo, 'web', true], ['open_preview', pdf, 'web', true]
    ] as const) {
      const url = tool === 'open_url' ? pathToFileURL(input).href : input
      const result = await openProjectResult(tool, url, false, 'p', ports)
      assert.equal(result.opened, true)
      assert.equal(result.kind, 'preview')
      assert.equal(result.format, format)
      assert.equal(result.outside, outside)
      assert.equal(result.tabId, FILE_PREVIEW_ID)
      assert.deepEqual(Object.keys(state.tabs), [FILE_PREVIEW_ID])
    }
    await assert.rejects(preview({ id: 1 }, path.join(temp, '없음.png')), /파일을 찾을 수 없습니다/)
    await assert.rejects(preview({ id: 1 }, root), /파일을 찾을 수 없습니다/)
    await assert.rejects(preview({ id: 1 }, 'raw.bin'), /지원하지 않는 파일/)
    await assert.rejects(openProjectResult('open_url', 'example.test', false, 'p', {
      ...ports, open: async () => { throw new Error('창이 닫혔습니다.') }
    }), /창이 닫혔습니다/)
  } finally { rmSync(temp, { recursive: true, force: true }) }
})
