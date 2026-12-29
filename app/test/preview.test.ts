import './helpers/i18n'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { previewPath, samePreviewFolder } from '../src/main/browser/previewPaths'
import { validateWorkspace } from '../src/main/store/workspaceTabs'
import type { Api } from '../src/shared/ipc-types'
import { closedPreviewFence, editorPreviewFormat, FILE_PREVIEW_ID, previewFileEvent, previewTabTitle, relativeResource, resolveDiffPreview } from '../src/renderer/src/preview/files'
import { diffBesidePreview, followPreviewModeForSelection } from '../src/renderer/src/follow/previewLayout'
import { planPlacement } from '../src/renderer/src/workspace/layout'
import { FOLLOW_DIFF_KEY } from '../src/renderer/src/follow/changes'
import { initialWorkspace, workspaceReducer as reduce, type Action } from '../src/renderer/src/workspace/store'

const id = FILE_PREVIEW_ID
const open = (file: string): Action => ({ type: 'open', id: file, tab: { kind: 'file', key: file, title: file } })
const preview = (file: string, sourceId?: string): Extract<Action, { type: 'showPreview' }> => ({
  type: 'showPreview', beside: sourceId ? 'file' : undefined,
  tab: { key: file, title: file, state: { format: editorPreviewFormat(file) ?? 'web', sourceId } }
})

test('Preview titles use the new label without renaming regular tabs', () => {
  assert.equal(previewTabTitle(FILE_PREVIEW_ID, '미리보기 · README.md'), 'Preview · README.md')
  assert.equal(previewTabTitle(FILE_PREVIEW_ID, 'Preview · site.html'), 'Preview · site.html')
  assert.equal(previewTabTitle('ordinary', '미리보기 · README.md'), '미리보기 · README.md')
})
const server = (url: string): Action => ({ type: 'showPreview',
  tab: { key: url, title: url, state: { url, sourceUrl: url } }
})

test('chat previews require a closed Markdown fence, including in quotes and lists', () => {
  const examples = [
    ['before\r\n```mermaid\r\ngraph TD\r\n```', 'graph TD\n', true],
    ['```mermaid\ngraph TD', 'graph TD\n', false],
    ['```mermaid\ngraph TD\n``', 'graph TD\n``\n', false],
    ['````mermaid\ngraph TD\n```', 'graph TD\n```\n', false],
    ['```mermaid\ngraph TD\n    ```', 'graph TD\n    ```\n', false],
    ['```mermaid\ngraph TD\n> ```', 'graph TD\n> ```\n', false],
    ['> ~~~html\n> <h1>Preview</h1>\n> ~~~~', '<h1>Preview</h1>\n', true],
    ['- ```mermaid\n  graph TD\n  ```', 'graph TD\n', true],
    ['```html\n\n```', '', true]
  ] as const
  for (const [markdown, source, closed] of examples) {
    assert.equal(closedPreviewFence(markdown, markdown.search(/[`~]{3}/), markdown.length, source), closed, markdown)
  }
})

test('Mermaid source files use editor Preview, HTML remains a web file', () => {
  assert.equal(editorPreviewFormat('diagrams/process.MMD'), 'mermaid')
  assert.equal(editorPreviewFormat('process.mermaid'), 'mermaid')
  assert.equal(editorPreviewFormat('process.mermaid.txt'), undefined)
  assert.equal(editorPreviewFormat('index.html'), 'web')
})

test('chat HTML iframe opts into scripts alone and uses the isolated document policy', async () => {
  const [frame, renderer, protocol] = await Promise.all([
    readFile(new URL('../src/renderer/src/preview/HtmlBlockPreview.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../src/main/browser/localPreview.ts', import.meta.url), 'utf8')
  ])
  assert.match(frame, /<iframe[^>]*sandbox="allow-scripts"[^>]*src=\{result.url\}/)
  assert.match(renderer, /frame-src hanul-html-preview:/)
  assert.match(protocol, /default-src 'none'; script-src 'unsafe-inline'/)
  assert.match(protocol, /form-action 'none'; base-uri 'none'; sandbox allow-scripts/)
  assert.match(protocol, /'Connection-Allowlist': '\(\)'/)
})

test('Diff Preview targets Markdown and HTML inside the project', async () => {
  const checked: string[] = []
  const invoke = (async (channel: string, project: string, file: string) => {
    assert.equal(channel, 'fs.resolve')
    assert.equal(project, 'project')
    checked.push(file)
    return { relPath: file, outside: file.startsWith('outside/') }
  }) as Api['invoke']
  assert.deepEqual(await resolveDiffPreview(invoke, 'project', 'docs/README.MD'), { path: 'docs/README.MD', format: 'markdown' })
  assert.deepEqual(await resolveDiffPreview(invoke, 'project', 'web/site.htm'), { path: 'web/site.htm', format: 'web' })
  assert.equal(await resolveDiffPreview(invoke, 'project', 'outside/notes.md'), undefined)
  assert.equal(await resolveDiffPreview(invoke, 'project', 'src/page.ts'), undefined)
  assert.deepEqual(checked, ['docs/README.MD', 'web/site.htm', 'outside/notes.md'])
})

test('AI, Git and working file Diffs can open and toggle Preview without opening an editor', () => {
  for (const tab of [
    { kind: 'diff' as const, key: FOLLOW_DIFF_KEY, title: 'AI 작업' },
    { kind: 'diff' as const, key: 'git', title: 'Git', state: { repo: 'web', path: 'site.html', staged: false } },
    { kind: 'diff' as const, key: 'work', title: '작업 파일', state: { type: 'files', paths: ['web/site.html'] } }
  ]) {
    const diff = [open('unrelated.ts'), { type: 'open', tab, id: 'diff' } satisfies Action].reduce(reduce, initialWorkspace())
    const toggle = { ...preview('web/site.html'), beside: 'diff' } satisfies Action
    const together = reduce(diff, toggle)
    assert.deepEqual(together.outer.split?.order, ['diff', 'preview'])
    assert.equal(together.outer.active, 'diff')
    assert.deepEqual(together.kinds.file.groups.root.tabs, ['unrelated.ts'])
    assert.deepEqual(together.kinds.preview.groups.root.tabs, [id])
    assert.equal(together.kinds.diff.groups.root.active, 'diff')
    validateWorkspace(together)
    assert.deepEqual(reduce(initialWorkspace(), { type: 'restore', state: together }), together)
    const single = reduce(together, toggle)
    assert.deepEqual(single.outer, { active: 'diff' })
    assert.deepEqual(single.tabs, together.tabs)
  }
})

test('Diff Preview reuses an ordinary or solo Preview for the same open editor file', () => {
  const editorPreview = preview('README.md', 'README.md')
  const original = [open('README.md'), editorPreview,
    { type: 'open', id: 'diff', tab: { kind: 'diff', key: FOLLOW_DIFF_KEY, title: 'AI 작업' } } satisfies Action
  ].reduce(reduce, initialWorkspace())
  const toggle = { ...editorPreview, beside: 'diff' } satisfies Action
  // AI 작업 Diff를 열면 이미 같은 Preview 옆에 놓인다(여기서 다시 누르면 나란히 보기를 닫는 토글)
  const together = original
  assert.equal(diffBesidePreview(together), true)
  assert.deepEqual(together.kinds.file, original.kinds.file)
  const solo = reduce(together, { type: 'closeTabs', ids: ['diff'] })
  const git = reduce(solo, { type: 'open', id: 'git', tab: { kind: 'diff', key: 'git', title: 'Git' } })
  const reopened = reduce(git, toggle)
  assert.equal(diffBesidePreview(reopened), true)
  assert.deepEqual(reopened.kinds.file, original.kinds.file)
  assert.equal(reopened.kinds.diff.groups.root.active, 'git')
})

test('Editor Preview stays beside the editor when an AI work tab exists', () => {
  const state = [open('README.md'),
    { type: 'open', id: 'follow', tab: { kind: 'diff', key: FOLLOW_DIFF_KEY, title: 'AI work' } } satisfies Action,
    { type: 'selectKind', kind: 'file' } satisfies Action
  ].reduce(reduce, initialWorkspace())
  const shown = reduce(state, preview('README.md', 'README.md'))
  assert.deepEqual(shown.outer.split?.order, ['file', 'preview'])
  assert.equal(shown.outer.active, 'file')
  assert.deepEqual(shown.kinds.diff, state.kinds.diff)
  assert.ok(shown.tabs['README.md'])
})

test('text stays in the editor until explicitly opened beside it; another file reuses the preview and toggling closes the split', () => {
  let ws = [open('README.md'), open('index.html')].reduce(reduce, initialWorkspace())
  assert.equal(ws.tabs[id], undefined)
  assert.equal(ws.kinds.file.layout.type, 'group')
  ws = reduce(ws, preview('index.html', 'index.html'))
  assert.equal(ws.kinds.file.groups.root.active, 'index.html')
  assert.equal(ws.kinds.file.focusedGroup, 'root')
  assert.equal(ws.kinds.preview.groups.root.active, id)
  ws = reduce(ws, { type: 'activate', id: 'README.md' })
  ws = reduce(ws, preview('README.md', 'README.md'))
  assert.equal(ws.tabs[id].key, 'README.md')
  assert.equal(ws.kinds.file.groups.root.active, 'README.md')
  assert.equal(ws.kinds.file.focusedGroup, 'root')
  validateWorkspace(ws)
  ws = reduce(ws, preview('README.md', 'README.md'))
  assert.equal(ws.tabs[id].key, 'README.md')
  assert.deepEqual(ws.outer, { active: 'file' })
  assert.deepEqual(ws.kinds.file.layout, { type: 'group', group: 'root' })
  validateWorkspace(ws)
})

test('media and localhost share one preview tab and preserve ordinary browser and follow tabs', () => {
  let ws = [open('index.html'), preview('index.html', 'index.html'), preview('photo.png'), preview('notes.pdf')].reduce(reduce, initialWorkspace())
  ws = reduce(ws, { type: 'open', id: 'follow', tab: { kind: 'diff', key: 'follow', title: '따라 보기' }, options: { preview: true } })
  assert.equal(ws.tabs[id].key, 'notes.pdf')
  assert.equal(ws.outer.active, 'diff')
  ws = reduce(ws, { type: 'open', id: 'other', tab: { kind: 'browser', key: 'https://example.com/', title: 'Example', state: { url: 'https://example.com/' } } })
  ws = reduce(ws, server('http://localhost:8080/'))
  ws = reduce(ws, server('http://127.0.0.1:3000/'))
  assert.equal(ws.tabs[id].kind, 'preview')
  assert.equal(ws.tabs[id].key, 'http://127.0.0.1:3000/')
  assert.equal(ws.kinds.file.layout.type, 'group')
  assert.deepEqual(ws.kinds.browser.groups.root.tabs, ['other'])
  assert.equal(ws.tabs.follow.kind, 'diff')
  validateWorkspace(ws)
  ws = reduce(ws, preview('notes.pdf'))
  assert.equal(ws.tabs[id].kind, 'preview')
  assert.deepEqual(ws.kinds.browser.groups.root.tabs, ['other'])
  validateWorkspace(ws)
})

test('local preview resolves encoded paths, rejects escaping links, and only matches related folders', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'hanul-preview-'))
  try {
    const root = path.join(temp, 'project')
    await mkdir(path.join(root, 'docs'), { recursive: true })
    await mkdir(path.join(temp, 'outside'))
    await symlink(path.join(temp, 'outside'), path.join(root, 'escape'), 'junction')
    const url = (resource: string) => new URL(`hanul-preview://token/${resource}`)
    assert.equal(previewPath(root, url('docs/%ED%95%9C%EA%B8%80%20%23.png')).file, path.join(root, 'docs', '한글 #.png'))
    assert.throws(() => previewPath(root, url('escape/secret.txt')), /프로젝트 폴더 밖/)
    assert.throws(() => previewPath(root, url('docs/%2e%2e%5cescape%5csecret.txt')), /경로/)
    assert.throws(() => previewPath(root, url('docs/data.txt%3Adata')), /경로/)
    assert.equal(samePreviewFolder('docs/index.html', 'docs/main.css'), true)
    assert.equal(samePreviewFolder('docs/index.html', 'docs/examples/main.css'), false)
    assert.equal(relativeResource('docs/README.md', './photo%20one.png?v=1'), 'docs/photo one.png')
    assert.equal(relativeResource('docs/README.md', '../../secret.png'), undefined)
    assert.equal(relativeResource('docs/README.md', pathToFileURL(temp).href), undefined)
  } finally { await rm(temp, { recursive: true, force: true }) }
})

test('preview refresh takes its own file and nonignored file changes for its project', () => {
  const event = { projectId: 'p', relPath: 'docs/page.html', kind: 'change' as const }
  assert.equal(previewFileEvent('p', 'docs/page.html', event), true)
  assert.equal(previewFileEvent('p', 'docs/page.html', { ...event, kind: 'unlink' }), true)
  assert.equal(previewFileEvent('p', 'docs/page.html', { ...event, gitIgnored: true }), true)
  assert.equal(previewFileEvent('p', 'docs/page.html', { ...event, relPath: 'docs/other.css', gitIgnored: true }), false)
  assert.equal(previewFileEvent('p', 'docs/page.html', { ...event, kind: 'addDir' }), false)
  assert.equal(previewFileEvent('other', 'docs/page.html', event), false)
})

test('Preview 칸을 빼면 한 장을 유지하고 따라보기 배치를 알린다', () => {
  const state = [open('readme.md'), preview('readme.md', 'readme.md')].reduce(reduce, initialWorkspace())
  const command = { type: 'removeKind', kind: 'preview' } as const
  const plan = planPlacement(state, command)
  assert.equal(plan?.type, 'outer')
  if (plan?.type !== 'outer') return
  assert.deepEqual(plan.removals, [{ kind: 'preview', remaining: 'file' }])
  const solo = reduce(state, { type: 'place', command })
  assert.equal(solo.tabs[FILE_PREVIEW_ID], state.tabs[FILE_PREVIEW_ID])
  assert.equal(solo.outer.split, undefined)
  assert.equal(reduce(solo, { type: 'closeTabs', ids: [FILE_PREVIEW_ID] }).tabs[FILE_PREVIEW_ID], undefined)
})

test('사용자가 고른 Diff와 Preview 칸이 보기 방식을 정한다', () => {
  const solo = reduce(initialWorkspace(), preview('readme.md'))
  const split = reduce(solo, { type: 'place', command: { type: 'beside', kind: 'diff', side: 'left' } })
  assert.equal(followPreviewModeForSelection(solo.outer), 'preview')
  assert.equal(followPreviewModeForSelection(split.outer), 'both')
  assert.equal(followPreviewModeForSelection(reduce(split, { type: 'selectKind', kind: 'diff' }).outer), 'both')
  assert.equal(followPreviewModeForSelection(reduce(split, { type: 'place', command: { type: 'keepKind', kind: 'diff' } }).outer), 'diff')
  assert.equal(followPreviewModeForSelection(reduce(split, { type: 'selectKind', kind: 'file' }).outer), undefined)
})
