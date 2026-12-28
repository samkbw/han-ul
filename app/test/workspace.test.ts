import { readFileSync } from 'node:fs'
import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { closingFileModels, closeTargetIds, expandedGroup, initialWorkspace, migrateWorkspace, workspaceReducer as reduce, type Action } from '../src/renderer/src/workspace/store'
import { validateWorkspace, saveWorkspace, readWorkspace } from '../src/main/store/workspaceTabs'
import { openDb } from '../src/main/store/db'
import type { WorkspaceState } from '../src/renderer/src/workspace/types'
import { activeWorkspacePath, followDiffVisible, visibleEditorTab } from '../src/renderer/src/workspace/activeFile'
import { FOLLOW_DIFF_KEY, pinnedFollowDiffKey } from '../src/renderer/src/follow/changes'
import { tabTooltip } from '../src/renderer/src/workspace/tabTooltip'
import { diffBesidePreview } from '../src/renderer/src/follow/previewLayout'
import { gitDiffLabel } from '../src/shared/ipc-types'
import { FILE_PREVIEW_ID } from '../src/renderer/src/preview/files'
import { dropSide, groupBounds, planPlacement, tabInsertion } from '../src/renderer/src/workspace/layout'
const open = (id: string, preview = false, group?: string): Action => ({ type: 'open', id, tab: { kind: 'file', key: id, title: id }, options: { preview, group } })
const run = (...actions: Action[]) => actions.reduce(reduce, initialWorkspace())
const activePathContext: Parameters<typeof activeWorkspacePath>[1] = {
  projectId: 'p1', workspaceProjectId: 'p1', getFile: id => ({ projectId: 'p1', relPath: id }),
}

test('active workspace path follows the focused editor group and excludes other projects and outside files', () => {
  const s = run(open('first.md'), open('second.md'),
    { type: 'split', groupId: 'root', dir: 'row', tabId: 'second.md', newGroup: 'right' },
    { type: 'focusGroup', groupId: 'root' })
  assert.equal(activeWorkspacePath(s, activePathContext), 'first.md')
  assert.equal(activeWorkspacePath(s, { ...activePathContext, workspaceProjectId: 'p2' }), null)
  assert.equal(activeWorkspacePath(s, { ...activePathContext, getFile: id => ({ projectId: 'p2', relPath: id }) }), null)
  assert.equal(activeWorkspacePath(s, { ...activePathContext, getFile: id => ({ projectId: 'p1', relPath: id, outside: true }) }), null)
})

test('active AI diff follows the snapshot for the current project', () => {
  const s = run(open('editor.ts'), { type: 'open', id: 'follow', tab: { kind: 'diff', key: FOLLOW_DIFF_KEY, title: 'AI 작업' } })
  assert.equal(activeWorkspacePath(s, activePathContext), null)
  assert.equal(activeWorkspacePath(s, { ...activePathContext, followDiff: { projectId: 'p2', path: 'other.ts' } }), null)
  assert.equal(activeWorkspacePath(s, { ...activePathContext, followDiff: { projectId: 'p1', path: 'src/first.ts' } }), 'src/first.ts')
  assert.equal(activeWorkspacePath(s, { ...activePathContext, followDiff: { projectId: 'p1', path: 'src/next.ts' } }), 'src/next.ts')
})

test('active Git diff returns the project-relative file in the root or nested repo', () => {
  for (const [repo, expected] of [['.', 'src/app.ts'], ['packages/web', 'packages/web/src/app.ts'], ['../outside', null]]) {
    const s = run({ type: 'open', id: 'git', tab: { kind: 'diff', key: 'git', title: 'Git', state: { repo, path: 'src/app.ts', staged: false } } })
    assert.equal(activeWorkspacePath(s, activePathContext), expected)
  }
})

test('active working files tab returns its first path', () => {
  const s = run({ type: 'open', id: 'working', tab: { kind: 'diff', key: 'working', title: '작업 파일', state: { type: 'files', paths: ['first.ts', 'second.ts'] } } })
  assert.equal(activeWorkspacePath(s, activePathContext), 'first.ts')
})

test('active Markdown and HTML previews return the source editor path', () => {
  for (const [format, relPath] of [['markdown', 'docs/readme.md'], ['web', 'site/index.html']]) {
    const s = run(open('source'), { type: 'showPreview',
      tab: { key: 'old-path', title: 'Preview', state: { format, sourceId: 'source' } } })
    assert.equal(activeWorkspacePath(s, { ...activePathContext, getFile: () => ({ projectId: 'p1', relPath }) }), relPath)
    assert.equal(activeWorkspacePath(s, { ...activePathContext, getFile: () => undefined }), 'old-path')
  }
})

test('active image and PDF previews return their own file paths', () => {
  for (const key of ['assets/logo.png', 'docs/report.pdf', 'C:/outside/logo.png']) {
    const s = run(open('editor.ts'), { type: 'showPreview',
      tab: { key, title: '미리보기', state: { format: 'web' } } })
    assert.equal(activeWorkspacePath(s, activePathContext), key.startsWith('C:') ? null : key)
  }
})

test('active browser or empty pane has no workspace path', () => {
  const s = run(open('editor.ts'), { type: 'open', id: 'web', tab: { kind: 'browser', key: 'https://example.com', title: 'Web' } })
  assert.equal(activeWorkspacePath(s, activePathContext), null)
  assert.equal(activeWorkspacePath(initialWorkspace(), activePathContext), null)
})

test('the last focused outer pane controls the path in a diff and file split', () => {
  const s = run(open('editor.ts'),
    { type: 'open', id: 'git', tab: { kind: 'diff', key: 'git', title: 'Git', state: { repo: '.', path: 'changed.ts', staged: false } } },
    { type: 'openBeside', kind: 'file', anchor: 'diff' })
  assert.equal(activeWorkspacePath(s, activePathContext), 'changed.ts')
  const fileFocused = reduce(s, { type: 'focusGroup', groupId: 'root', kind: 'file' })
  assert.equal(activeWorkspacePath(fileFocused, activePathContext), 'editor.ts')
  const diffFocused = reduce(fileFocused, { type: 'focusGroup', groupId: 'root', kind: 'diff' })
  assert.equal(activeWorkspacePath(diffFocused, activePathContext), 'changed.ts')
})

const openReadmePreview: Action = { type: 'showPreview',
  tab: { key: 'README.md', title: 'Preview · README.md', state: { format: 'markdown', sourceId: 'README.md' } } }
const openFollowDiff: Action = { type: 'open', id: 'follow', tab: { kind: 'diff', key: FOLLOW_DIFF_KEY, title: 'AI 작업' }, options: { preview: true } }
const followSplit: Action = { type: 'openBeside', kind: 'preview', anchor: 'diff' }

test('pinning AI work opens the file beside it in its split and saves the comparison', () => {
  const comparison = { type: 'follow-file' as const, path: 'src/a.ts', original: 'before', modified: 'after', label: '작업 시작 전 ↔ 지금' }
  const git: Action = { type: 'open', id: 'git', tab: { kind: 'diff', key: 'git', title: 'Git' } }
  const pin: Action = { type: 'pinFollowFile', id: 'follow', newId: 'pinned', comparison }
  const s = run(git, openFollowDiff, { type: 'split', kind: 'diff', groupId: 'root', dir: 'row', tabId: 'follow', newGroup: 'right' },
    { type: 'focusGroup', kind: 'diff', groupId: 'root' }, pin)
  assert.deepEqual(s.kinds.diff.groups.root.tabs, ['git'])
  assert.deepEqual(s.kinds.diff.groups.right, { id: 'right', tabs: ['follow', 'pinned'], active: 'pinned' })
  assert.equal(s.kinds.diff.focusedGroup, 'right')
  assert.equal(s.tabs.follow.pinned, false)
  assert.equal(s.tabs.follow.preview, true)
  assert.equal(s.tabs.pinned.title, 'a.ts')
  assert.equal(s.tabs.pinned.pinned, true)
  assert.equal(s.tabs.pinned.preview, false)
  assert.equal(activeWorkspacePath(s, activePathContext), comparison.path)
  assert.deepEqual(reduce(s, { ...pin, newId: 'repeated' }).kinds.diff.groups.right.tabs, ['follow', 'pinned'])

  const unpinned = reduce(s, { type: 'togglePin', id: 'pinned' })
  assert.equal(unpinned.tabs.pinned.pinned, false)
  assert.equal(unpinned.tabs.follow.pinned, false)
  validateWorkspace(unpinned)
  const following = reduce(unpinned, openFollowDiff)
  assert.equal(following.kinds.diff.groups.right.active, 'follow')
  assert.equal(following.tabs.pinned.preview, true)
  assert.equal(reduce(following, { type: 'togglePin', id: 'pinned' }).tabs.pinned.pinned, true)

  const db = openDb(':memory:')
  try {
    saveWorkspace(db, 'p1', s)
    assert.deepEqual(readWorkspace(db, 'p1', process.cwd())?.tabs.pinned, s.tabs.pinned)
  } finally { db.close() }
})

test('AI 작업 분할은 원래 탭을 유지하고 새 칸에 고정 Diff를 연다', () => {
  const state = run(openFollowDiff)
  const command = {
    type: 'duplicate', kind: 'diff', groupId: 'root',
    side: 'right', newGroup: 'right', newTab: 'pinned',
  } as const
  const comparison = {
    type: 'follow-file' as const, path: 'src/a.ts',
    original: 'before', modified: 'after', label: '작업 시작 전 ↔ 지금',
  }

  assert.equal(reduce(state, { type: 'place', command }), state)
  const split = reduce(state, { type: 'place', command: { ...command, comparison } })
  const pinned = reduce(state, { type: 'pinFollowFile', id: 'follow', newId: 'pinned', comparison })
  assert.deepEqual(split.tabs, pinned.tabs)
  assert.deepEqual(split.kinds.diff.groups.root.tabs, ['follow'])
  assert.deepEqual(split.kinds.diff.groups.right, { id: 'right', tabs: ['pinned'], active: 'pinned' })
  assert.equal(reduce(split, openFollowDiff).kinds.diff.focusedGroup, 'root')
  validateWorkspace(split)
})

test('Preview focus selects its source while leaving the editor tabs alone', () => {
  const state = run(open('README.md'), openReadmePreview, open('unrelated.ts'), openFollowDiff, followSplit)
  const focused = reduce(state, { type: 'focusGroup', groupId: 'root', kind: 'preview' })
  assert.equal(focused.kinds.file.groups.root.active, 'unrelated.ts')
  assert.equal(activeWorkspacePath(focused, activePathContext), 'README.md')
})

test('restoring after the transient AI tab disappears drops its split and finds a populated kind', () => {
  const web: Action = { type: 'open', id: 'web', tab: { kind: 'browser', key: 'https://example.com', title: 'Web' } }
  for (const [state, expected] of [[run(openFollowDiff), 'file'],
    [run(web, openFollowDiff, { type: 'openBeside', kind: 'browser', anchor: 'diff' }), 'browser']] as const) {
    delete state.tabs.follow
    state.kinds.diff = initialWorkspace().kinds.diff
    assert.deepEqual(reduce(initialWorkspace(), { type: 'restore', state, pruneKinds: ['diff'] }).outer, { active: expected })
  }
})

test('follow shows just the Preview group while keeping editor groups and tabs', () => {
  const editor = run(open('README.md'), openReadmePreview)
  const together = [openFollowDiff, followSplit].reduce(reduce, editor)
  assert.deepEqual(together.outer.split?.order, ['diff', 'preview'])
  assert.deepEqual(together.kinds.file, editor.kinds.file)
  assert.deepEqual(together.tabs['README.md'], editor.tabs['README.md'])

  for (const action of [{ type: 'selectKind', kind: 'file' }, open('another.ts'), { type: 'activate', id: 'README.md' }] satisfies Action[]) {
    const restored = reduce(together, action)
    // Opening a hidden kind swaps its pane; only the plain kind switch leaves the split.
    assert.equal(restored.outer.active, 'file')
    assert.deepEqual(restored.outer.split?.order, action.type === 'selectKind' ? undefined : ['file', 'preview'])
    assert.deepEqual(restored.kinds.file.layout, editor.kinds.file.layout)
    assert.ok(restored.tabs[FILE_PREVIEW_ID])
  }
})

test('legacy Preview tabs migrate from editor and browser panes and old follow layouts restore safely', () => {
  const together = run(open('README.md'), openReadmePreview, openFollowDiff, followSplit)
  const saved = structuredClone(together)
  saved.tabs[FILE_PREVIEW_ID].kind = 'file'
  saved.kinds.file.groups.root.tabs.push(FILE_PREVIEW_ID)
  saved.kinds.preview = initialWorkspace().kinds.preview
  const split = { ...saved.outer.split!, order: ['diff', 'file'] as const }
  for (const previewOnly of [undefined, true] as const) {
    const migrated = migrateWorkspace({ ...saved, outer: { active: 'diff', split: { ...split, order: [...split.order] }, previewOnly } })
    assert.deepEqual(migrated, together)
    validateWorkspace(migrated)
  }
  const soloPreview = migrateWorkspace({ ...saved, outer: { active: 'file', previewOnly: true } })
  assert.deepEqual(soloPreview.outer, { active: 'preview' })

  const browser = run({ type: 'open', id: FILE_PREVIEW_ID, tab: {
    kind: 'browser', key: 'http://localhost:3000/path', title: 'Local', state: { url: 'http://localhost:3000/path', sourceUrl: 'http://localhost:3000/' }
  } })
  const local = migrateWorkspace(browser)
  assert.equal(local.tabs[FILE_PREVIEW_ID].kind, 'preview')
  assert.deepEqual(local.tabs[FILE_PREVIEW_ID].state, browser.tabs[FILE_PREVIEW_ID].state)
  assert.deepEqual(local.outer, { active: 'preview' })
  assert.equal(activeWorkspacePath(local, activePathContext), null)
  validateWorkspace(local)

  const missingDiff = structuredClone(together)
  delete missingDiff.tabs.follow
  missingDiff.kinds.diff = initialWorkspace().kinds.diff
  const restored = reduce(initialWorkspace(), { type: 'restore', state: missingDiff, pruneKinds: ['diff'] })
  assert.deepEqual(restored.outer, { active: 'preview' })
  assert.ok(restored.tabs['README.md'])
  assert.deepEqual(reduce(together, { type: 'closeTabs', ids: [FILE_PREVIEW_ID] }).outer, { active: 'diff' })
  assert.deepEqual(reduce(together, { type: 'closeTabs', ids: ['follow'] }).outer, { active: 'preview' })
})

test('opening beside replaces the opposite pane and closing the layout keeps each tab', () => {
  const start = run(open('README.md'), openReadmePreview, openFollowDiff)
  const paired = reduce(start, { type: 'openBeside', kind: 'preview', side: 'top' })
  assert.deepEqual(paired.outer.split, { dir: 'column', order: ['preview', 'diff'], sizes: [1, 1], solo: 'preview' })
  const sized = reduce(paired, { type: 'resizeOuter', sizes: [2, 3] })
  const replaced = reduce(sized, { type: 'openBeside', kind: 'browser' })
  assert.deepEqual(replaced.outer.split, { dir: 'column', order: ['browser', 'diff'], sizes: [2, 3], solo: 'browser' })
  const focused = reduce(replaced, { type: 'selectKind', kind: 'browser' })
  const solo = reduce(focused, { type: 'place', command: { type: 'keepKind', kind: focused.outer.active } })
  assert.deepEqual(solo.outer, { active: 'browser' })
  assert.deepEqual(solo.tabs, start.tabs)
  assert.deepEqual(solo.kinds, start.kinds)
  const intact = reduce(initialWorkspace(), { type: 'restore', state: replaced })
  assert.deepEqual(intact.outer, replaced.outer)
  validateWorkspace(intact)
})

test('a background follow update leaves a user editor and browser split intact', () => {
  const manual = run(open('README.md'), openReadmePreview,
    { type: 'openBeside', kind: 'browser', anchor: 'file' }, { type: 'resizeOuter', sizes: [3, 2] })
  assert.equal(openFollowDiff.type, 'open')
  const changed = reduce(manual, { ...openFollowDiff, options: { preview: true, background: true } })
  assert.deepEqual(changed.outer, manual.outer)
  assert.deepEqual(changed.kinds.file, manual.kinds.file)
  assert.equal(diffBesidePreview(changed), false)
  assert.equal(changed.tabs.follow.key, FOLLOW_DIFF_KEY)
  assert.deepEqual(migrateWorkspace(changed).outer, manual.outer)
})

test('open focuses an existing identity across groups without mutating input', () => {
  const start = initialWorkspace()
  const a = reduce(start, open('a'))
  assert.deepEqual(start, initialWorkspace())
  const b = reduce(a, { type: 'split', groupId: 'root', dir: 'row', newGroup: 'right' })
  const c = reduce(b, open('a', true, 'root'))
  assert.equal(Object.keys(c.tabs).length, 1)
  assert.equal(c.kinds.file.focusedGroup, 'right')
  assert.equal(c.kinds.file.groups.right.active, 'a')
  validateWorkspace(c)
})
test('preview replacement and promotion preserve one preview per group', () => {
  let s = run(open('a', true), open('b', true))
  assert.deepEqual(Object.keys(s.tabs), ['b'])
  s = reduce(s, open('b'))
  assert.equal(s.tabs.b.pinned, true)
  assert.equal(s.tabs.b.preview, false)
  validateWorkspace(s)
})
test('pin, unpin, toggle and editing preserve preview invariants', () => {
  let s = run(open('a', true), { type: 'markEdited', id: 'a' }, open('b', true))
  assert.equal(s.tabs.a.pinned, true)
  s = reduce(s, { type: 'unpin', id: 'a' })
  assert.equal(s.tabs.b.pinned, true)
  assert.equal(s.tabs.a.preview, true)
  s = reduce(s, { type: 'togglePin', id: 'a' })
  s = reduce(s, { type: 'pin', id: 'a' })
  assert.equal(s.tabs.a.pinned, true)
  validateWorkspace(s)
})
test('close selects adjacent tab and retains the final group', () => {
  let s = run(open('a'), open('b'), open('c'), { type: 'activate', id: 'b' }, { type: 'closeTabs', ids: ['b'] })
  assert.equal(s.kinds.file.groups.root.active, 'c')
  s = reduce(reduce(s, { type: 'closeTabs', ids: ['a'] }), { type: 'closeTabs', ids: ['c'] })
  assert.deepEqual(s.kinds.file.layout, { type: 'group', group: 'root' })
  assert.equal(s.kinds.file.groups.root.active, undefined)
  validateWorkspace(s)
})
test('row and column splits move selected and active tabs', () => {
  let s = run(open('a'), open('b'), { type: 'split', groupId: 'root', dir: 'row', tabId: 'a', newGroup: 'right' })
  assert.deepEqual(s.kinds.file.groups.root.tabs, ['b'])
  assert.deepEqual(s.kinds.file.groups.right.tabs, ['a'])
  s = reduce(s, { type: 'split', groupId: 'right', dir: 'column', newGroup: 'bottom' })
  assert.equal(s.kinds.file.focusedGroup, 'bottom')
  assert.deepEqual(s.kinds.file.groups.bottom.tabs, ['a'])
  validateWorkspace(s)
})
test('closing a nested split removes empty groups and collapses ancestors', () => {
  const s = run(open('a'), open('b'), { type: 'split', groupId: 'root', dir: 'row', tabId: 'a', newGroup: 'right' },
    { type: 'split', groupId: 'right', dir: 'column', newGroup: 'bottom' }, { type: 'closeTabs', ids: ['a'] })
  assert.deepEqual(s.kinds.file.layout, { type: 'group', group: 'root' })
  assert.deepEqual(Object.keys(s.kinds.file.groups), ['root'])
  assert.equal(s.kinds.file.focusedGroup, 'root')
  validateWorkspace(s)
})
test('closing a split merges tabs in visual order and preserves the active preview', () => {
  let s = run(open('a', true), { type: 'splitTo', groupId: 'root', side: 'left', newGroup: 'left' }, open('b', true, 'left'))
  s = reduce(s, { type: 'place', command: { type: 'merge', kind: 'file', groupId: 'left' } })
  assert.deepEqual(s.kinds.file.layout, { type: 'group', group: 'left' })
  assert.deepEqual(s.kinds.file.groups.left, { id: 'left', tabs: ['b', 'a'], active: 'b' })
  assert.equal(s.tabs.b.preview, true)
  assert.equal(s.tabs.a.pinned, true)
  validateWorkspace(s)
})
test('closing the focused group selects its nearest surviving visual sibling', () => {
  const s = run(open('a'), open('b'), open('c'),
    { type: 'splitTo', groupId: 'root', side: 'left', tabId: 'a', newGroup: 'left' },
    { type: 'splitTo', groupId: 'root', side: 'left', tabId: 'b', newGroup: 'middle' },
    { type: 'activate', id: 'a' }, { type: 'closeTabs', ids: ['a'] })
  assert.equal(s.kinds.file.focusedGroup, 'middle')
  assert.equal(s.kinds.file.groups.middle.active, 'b')
  validateWorkspace(s)
})
test('moveTab reorders and removes empty source groups', () => {
  let s = run(open('a'), open('b'), open('c'), { type: 'moveTab', id: 'c', toGroup: 'root', index: 0 })
  assert.deepEqual(s.kinds.file.groups.root.tabs, ['c', 'a', 'b'])
  s = reduce(s, { type: 'split', groupId: 'root', dir: 'row', tabId: 'a', newGroup: 'right' })
  s = reduce(s, { type: 'moveTab', id: 'a', toGroup: 'root', index: 1 })
  assert.deepEqual(s.kinds.file.groups.root.tabs, ['c', 'a', 'b'])
  assert.equal(s.kinds.file.groups.right, undefined)
  validateWorkspace(s)
})
test('moving a preview preserves the destination preview and content', () => {
  let s = run(open('a', true), { type: 'split', groupId: 'root', dir: 'row', newGroup: 'right' }, open('b', true, 'root'))
  s = reduce(s, { type: 'moveTab', id: 'a', toGroup: 'root', index: 0 })
  assert.equal(s.tabs.a.pinned, true)
  assert.equal(s.tabs.b.preview, true)
  validateWorkspace(s)
})
test('resize addresses nested splits and rejects invalid sizes and paths', () => {
  let s = run(open('a'), open('b'), { type: 'split', groupId: 'root', dir: 'row', tabId: 'a', newGroup: 'right' },
    { type: 'split', groupId: 'right', dir: 'column', newGroup: 'bottom' })
  s = reduce(s, { type: 'resize', splitPath: [1], sizes: [3, 2] })
  if (s.kinds.file.layout.type === 'split') assert.deepEqual(s.kinds.file.layout.children[1].type === 'split' && s.kinds.file.layout.children[1].sizes, [3, 2])
  else assert.fail('split expected')
  for (const action of [{ type: 'resize', splitPath: [], sizes: [0, 1] }, { type: 'resize', splitPath: [8], sizes: [1, 1] }] as Action[]) assert.equal(reduce(s, action), s)
  validateWorkspace(s)
})
test('restore preserves mixed kinds and serializable state with independent copies', () => {
  const saved = run(open('a'), { type: 'open', id: 'web', tab: { kind: 'browser', key: 'https://example.com', title: 'Web', state: { scroll: 10 } } })
  const s = reduce(initialWorkspace(), { type: 'restore', state: saved })
  assert.deepEqual(s, saved)
  assert.notEqual(s.tabs, saved.tabs)
  validateWorkspace(s)
})
test('unknown targets leave the state unchanged', () => {
  const s = initialWorkspace()
  for (const action of [{ type: 'closeTabs', ids: ['missing'] }, { type: 'moveTab', id: 'missing', toGroup: 'root', index: 0 }, { type: 'split', groupId: 'missing', dir: 'row', newGroup: 'other' }] as Action[]) assert.equal(reduce(s, action), s)
})
test('focusing an empty group routes new tabs there', () => {
  let s = run(open('a'), { type: 'split', groupId: 'root', dir: 'row', newGroup: 'right' })
  s = reduce(s, { type: 'focusGroup', groupId: 'root' })
  s = reduce(s, open('b', true))
  assert.equal(s.kinds.file.groups.root.active, 'b')
  assert.equal(s.kinds.file.groups.right.active, 'a')
  validateWorkspace(s)
})
test('different kinds can use the same key without conflating identities', () => {
  const s = run(open('same'), { type: 'open', id: 'browser', tab: { kind: 'browser', key: 'same', title: 'Preview' } })
  assert.deepEqual(s.kinds.file.groups.root.tabs, ['same'])
  assert.deepEqual(s.kinds.browser.groups.root.tabs, ['browser'])
  validateWorkspace(s)
})
test('mixed transition sequences preserve all workspace invariants', () => {
  let s = initialWorkspace(), seed = 1927
  const next = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n }
  for (let i = 0; i < 500; i++) {
    const groups = Object.keys(s.kinds.file.groups), ids = Object.keys(s.tabs)
    const groupId = groups[next(groups.length)], id = ids[next(ids.length)]
    let action: Action
    switch (next(8)) {
      case 0: action = open(`file-${i}`, !!next(2)); break
      case 1: action = { type: 'split', groupId, dir: next(2) ? 'row' : 'column', newGroup: `group-${i}` }; break
      case 2: action = { type: 'moveTab', id, toGroup: groupId, index: next(5) }; break
      case 3: action = { type: 'closeTabs', ids: [id] }; break
      case 4: action = { type: 'togglePin', id }; break
      case 5: action = { type: 'markEdited', id }; break
      case 6: action = { type: 'activate', id }; break
      default: action = { type: 'focusGroup', groupId }
    }
    s = reduce(s, action)
    validateWorkspace(s)
  }
})
test('project persistence isolates projects, prunes missing files and keeps the last group', () => {
  const db = openDb(':memory:')
  try {
    const saved = run(open('missing-file'), { type: 'split', groupId: 'root', dir: 'column', newGroup: 'bottom' })
    saveWorkspace(db, 'p1', saved)
    const web = run({ type: 'open', id: 'web', tab: { kind: 'browser', key: 'https://example.com', title: 'Web' } })
    saveWorkspace(db, 'p2', web)
    const restored = readWorkspace(db, 'p1', process.cwd())!
    assert.deepEqual(Object.keys(restored.tabs), [])
    assert.equal(Object.keys(restored.kinds.file.groups).length, 1)
    validateWorkspace(restored)
    assert.deepEqual(readWorkspace(db, 'p2', process.cwd()), web)
    const split = run(open('test/workspace.test.ts'), { type: 'split', groupId: 'root', dir: 'row', newGroup: 'right' })
    saveWorkspace(db, 'existing-file', split)
    assert.deepEqual(readWorkspace(db, 'existing-file', process.cwd()), JSON.parse(JSON.stringify(split)))
    assert.equal(readWorkspace(db, 'new-project', process.cwd()), null)
    assert.throws(() => saveWorkspace(db, 'bad', {} as WorkspaceState))
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('workspace.state:broken', '{')
    assert.equal(readWorkspace(db, 'broken', process.cwd()), null)
  } finally { db.close() }
})

test('kind selection, outer splits, resize and unsplit preserve inner layouts', () => {
  let s = run(open('a'), open('b'), { type: 'split', kind: 'file', groupId: 'root', dir: 'row', newGroup: 'right' })
  const file = structuredClone(s.kinds.file)
  s = reduce(s, { type: 'selectKind', kind: 'browser' })
  assert.equal(s.outer.active, 'browser')
  for (const dir of ['row', 'column'] as const) {
    s = reduce(s, { type: 'openBeside', kind: 'browser', anchor: 'file', side: dir === 'row' ? 'right' : 'bottom' })
    assert.equal(s.outer.split?.dir, dir)
    s = reduce(s, { type: 'resizeOuter', sizes: [3, 2] })
    assert.deepEqual(s.outer.split?.sizes, [3, 2])
    assert.equal(reduce(s, { type: 'resizeOuter', sizes: [0, 2] }), s)
    s = reduce(s, open('a'))
    assert.equal(s.outer.active, 'file')
    assert.ok(s.outer.split)
    validateWorkspace(s)
    assert.deepEqual(reduce(initialWorkspace(), { type: 'restore', state: s }), s)
    s = reduce(s, { type: 'place', command: { type: 'keepKind', kind: s.outer.active } })
    assert.equal(s.outer.split, undefined)
  }
  assert.deepEqual(s.kinds.file.layout, file.layout)
  assert.deepEqual(s.kinds.file.groups, file.groups)
})
test('opening and activating switch kinds and moves cannot cross kind boundaries', () => {
  let s = run(open('a'), { type: 'open', id: 'web', tab: { kind: 'browser', key: 'https://example.com', title: 'Web' } })
  assert.equal(s.outer.active, 'browser')
  assert.equal(reduce(s, { type: 'moveTab', id: 'a', kind: 'browser', toGroup: 'root', index: 0 }), s)
  s = reduce(s, { type: 'activate', id: 'a' })
  assert.equal(s.outer.active, 'file')
  assert.deepEqual(s.kinds.browser.groups.root.tabs, ['web'])
  validateWorkspace(s)
})
test('legacy mixed groups migrate by kind preserving layout sizes and focused tab', () => {
  const a = { id: 'a', kind: 'file' as const, key: 'a', title: 'a', pinned: true, preview: false }
  const b = { ...a, id: 'b', kind: 'browser' as const }
  const c = { ...a, id: 'c' }
  const legacy = { tabs: { a, b, c }, groups: { root: { id: 'root', tabs: ['a', 'b'], active: 'b' }, right: { id: 'right', tabs: ['c'], active: 'c' } }, focusedGroup: 'root', layout: { type: 'split' as const, dir: 'row' as const, sizes: [3, 2], children: [{ type: 'group' as const, group: 'root' }, { type: 'group' as const, group: 'right' }] } }
  const s = migrateWorkspace(legacy)
  assert.equal(s.outer.active, 'browser')
  assert.deepEqual(s.kinds.file.layout, legacy.layout)
  assert.deepEqual(s.kinds.browser.layout, { type: 'group', group: 'root' })
  assert.deepEqual(s.kinds.file.groups.root.tabs, ['a'])
  validateWorkspace(s)
  assert.deepEqual(migrateWorkspace(s), s)
  const saved = { ...s, recentActivity: ["diff", "preview"] }
  assert.deepEqual(migrateWorkspace(saved), s)
  const db = openDb(':memory:')
  try {
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run('workspace.state:legacy', JSON.stringify({ ...legacy, tabs: { a: { ...a, key: 'test/workspace.test.ts' }, b, c: { ...c, key: 'test/workspace.test.ts' } } }))
    assert.equal(readWorkspace(db, 'legacy', process.cwd())?.outer.active, 'browser')
  } finally { db.close() }
})

test('missing files prune only editor groups and preserve browser inner and outer splits', () => {
  const db = openDb(':memory:')
  try {
    const saved = run(open('missing-file'), { type: 'open', id: 'web', tab: { kind: 'browser', key: 'https://example.com', title: 'Web' } },
      { type: 'split', kind: 'browser', groupId: 'root', dir: 'column', newGroup: 'bottom' },
      { type: 'openBeside', kind: 'browser', anchor: 'file' }, { type: 'resizeOuter', sizes: [3, 2] })
    saveWorkspace(db, 'missing', saved)
    const restored = readWorkspace(db, 'missing', process.cwd())!
    assert.deepEqual(restored.kinds.browser, JSON.parse(JSON.stringify(saved.kinds.browser)))
    assert.deepEqual(restored.outer, saved.outer)
    assert.deepEqual(Object.keys(restored.tabs), ['web'])
    validateWorkspace(restored)
  } finally { db.close() }
})
test('splitTo places moved tabs on each edge, reuses same-direction parents and keeps contents', () => {
  let s = run(open('a'), open('b'), open('c'), { type: 'markEdited', id: 'c' })
  const before = structuredClone(s.tabs.a)
  s = reduce(s, { type: 'splitTo', groupId: 'root', side: 'left', tabId: 'a', newGroup: 'L' })
  assert.deepEqual(s.kinds.file.layout, { type: 'split', dir: 'row', sizes: [1, 1], children: [{ type: 'group', group: 'L' }, { type: 'group', group: 'root' }] })
  assert.deepEqual(s.tabs.a, before)
  s = reduce(s, { type: 'splitTo', groupId: 'root', side: 'right', tabId: 'b', newGroup: 'R' })
  const l = s.kinds.file.layout as Extract<typeof s.kinds.file.layout, { type: 'split' }>
  assert.deepEqual(l.children.map(c => c.type === 'group' && c.group), ['L', 'root', 'R'])
  assert.deepEqual(l.sizes, [1, .5, .5])
  assert.equal(reduce(s, { type: 'splitTo', groupId: 'R', side: 'bottom', tabId: 'b', newGroup: 'X' }), s)
  s = reduce(s, { type: 'splitTo', groupId: 'root', side: 'bottom', tabId: 'b', newGroup: 'X' })
  assert.equal(s.kinds.file.groups.R, undefined)
  assert.deepEqual(s.kinds.file.groups.X.tabs, ['b'])
  s = reduce(s, { type: 'splitTo', groupId: 'L', side: 'top', tabId: 'c', newGroup: 'T' })
  assert.equal(s.kinds.file.groups.root, undefined)
  assert.deepEqual(s.kinds.file.groups.T.tabs, ['c'])
  assert.equal(s.kinds.file.focusedGroup, 'T')
  validateWorkspace(s)
})
test('splitTo without a tab creates an empty target for a dropped file and rejects cross-kind moves', () => {
  let s = run(open('a'), { type: 'splitTo', groupId: 'root', side: 'bottom', newGroup: 'B' }, open('n', false, 'B'))
  assert.deepEqual(s.kinds.file.groups.B.tabs, ['n'])
  assert.deepEqual(s.kinds.file.groups.root.tabs, ['a'])
  s = reduce(s, { type: 'open', id: 'w', tab: { kind: 'browser', key: 'u', title: 'u', state: { url: 'u' } } })
  assert.equal(s, reduce(s, { type: 'splitTo', groupId: 'root', side: 'left', tabId: 'w', kind: 'file', newGroup: 'Z' }))
  validateWorkspace(s)
})

test('active AI diff beside preview reports the follow file and normalizes separators', () => {
  const s = run(open('editor.ts'), { type: 'open', id: 'follow', tab: { kind: 'diff', key: FOLLOW_DIFF_KEY, title: 'AI 작업' } })
  assert.equal(activeWorkspacePath(s, { ...activePathContext, followDiff: { projectId: 'p1', path: String.raw`src\a\b.ts` } }), 'src/a/b.ts')
  assert.equal(activeWorkspacePath(s, { ...activePathContext, followDiff: { projectId: 'p1', path: '../x.ts' } }), null)
})

test('placement reorders either visible kind and replaces the opposite kind in all four directions', () => {
  const s = run({ type: 'openBeside', kind: 'browser' }, { type: 'resizeOuter', sizes: [3, 2] })
  for (const [side, dir, first] of [
    ['left', 'row', true], ['right', 'row', false], ['top', 'column', true], ['bottom', 'column', false]
  ] as const) {
    for (const [kind, anchor, replaced] of [
      ['file', 'browser', undefined], ['browser', 'file', undefined], ['diff', 'file', 'browser']
    ] as const) {
      const command = { type: 'beside', kind, side } as const
      const plan = planPlacement(s, command)
      const next = reduce(s, { type: 'place', command })
      const order = first ? [kind, anchor] : [anchor, kind]
      if (dir === 'row' && order.join() === 'file,browser') {
        assert.equal(plan, undefined)
        assert.equal(next, s)
        continue
      }
      assert.equal(plan?.type, 'beside')
      assert.equal(plan.replaced, replaced)
      assert.deepEqual(next.outer, plan.outer)
      assert.deepEqual(next.outer.split?.order, order)
      assert.equal(next.outer.split?.dir, dir)
      assert.equal(next.outer.active, 'file')
      if (dir === 'row') assert.equal(next.outer.split?.sizes[order.indexOf(anchor)], anchor === 'file' ? 3 : 2)
      validateWorkspace(next)
    }
  }
  const menu = reduce(s, { type: 'openBeside', kind: 'diff' })
  assert.deepEqual(menu.outer.split?.order, ['file', 'diff'])
  assert.deepEqual(menu.outer.split?.sizes, [3, 2])
})

test('placement rejects unusable drop edges and previews the layout after the source group disappears', () => {
  const state = run(open('a'), open('b'), { type: 'splitTo', groupId: 'root', side: 'right', tabId: 'b', newGroup: 'right' })
  const command = { type: 'edge', source: 'drop', kind: 'file', group: 'right', side: 'bottom', id: 'b', newGroup: 'new' } as const
  assert.equal(planPlacement(state, command), undefined)
  assert.equal(reduce(state, { type: 'place', command }), state)
  assert.equal(planPlacement(initialWorkspace(), { ...command, group: 'root', id: undefined }), undefined)
  const move = { ...command, group: 'root' }
  const plan = planPlacement(state, move)
  assert.equal(plan?.type, 'edge')
  const bounds = { left: 0, top: 0, width: 600, height: 408 }
  assert.deepEqual(groupBounds(plan.layout, 'new', Object.create(bounds)), { ...bounds, top: 208, height: 200 })
  assert.equal(dropSide(bounds, 300, 400), 'bottom')
  assert.equal(dropSide(bounds, 300, 200), undefined)
  const next = reduce(state, { type: 'place', command: move })
  assert.deepEqual(next.kinds.file.layout, plan.layout)
  assert.equal(next.kinds.file.groups.right, undefined)
  validateWorkspace(next)
  const single = run(open('a'))

})

test('placement inserts before or after a target tab without shifting no-op boundaries', () => {
  const state = run(open('a'), open('b'), open('c'))
  const { tabs } = state.kinds.file.groups.root
  assert.equal(tabInsertion(tabs, 'a', 'b', false), undefined)
  assert.equal(tabInsertion(tabs, 'a', 'a', true), undefined)
  for (const [id, target, after, order] of [
    ['c', 'a', false, ['c', 'a', 'b']], ['a', 'b', true, ['b', 'a', 'c']],
    ['b', 'c', true, ['a', 'c', 'b']], ['a', undefined, true, ['b', 'c', 'a']]
  ] as const) {
    const index = tabInsertion(tabs, id, target, after)
    assert.ok(index !== undefined)
    const next = reduce(state, { type: 'place', command: { type: 'insert', kind: 'file', group: 'root', id, index } })
    assert.deepEqual(next.kinds.file.groups.root.tabs, order)
    validateWorkspace(next)
  }
})

test('복제 분할은 탭과 복원 상태를 분리하고 마지막 보기에서만 파일 모델을 닫는다', () => {
  const source = 'test/workspace.test.ts'
  const state = run(open(source, true), open('other'),
    { type: 'place', command: { type: 'duplicate', kind: 'file', groupId: 'root', id: source, side: 'left', newGroup: 'left', newTab: 'copy' } })
  assert.equal(state.tabs.copy.modelId, source)
  assert.equal(state.tabs.copy.preview, true)
  assert.equal(state.kinds.file.groups.left.active, 'copy')
  assert.deepEqual(state.kinds.file.groups.root.tabs, [source, 'other'])
  assert.equal(activeWorkspacePath(state, activePathContext), source)
  assert.deepEqual(closingFileModels(state, ['copy']), [])
  assert.deepEqual(closingFileModels(state, ['copy', source]), [source])
  const saved = migrateWorkspace(JSON.parse(JSON.stringify(state)))
  assert.equal(saved.tabs.copy.modelId, source)
  assert.equal(saved.kinds.file.groups.left.active, 'copy')
  validateWorkspace(saved)
  const kept = reduce(state, { type: 'closeTabs', ids: [source] })
  assert.deepEqual(closingFileModels(kept, ['copy']), [source])
})

test('대상 그룹 닫기와 합치기는 다른 그룹이 활성 상태여도 대상에 적용된다', () => {
  const state = run(open('a'), open('b'), open('c'),
    { type: 'place', command: { type: 'duplicate', kind: 'file', groupId: 'root', side: 'right', newGroup: 'second', newTab: 'copy' } })
  const target = { kind: 'file', groupId: 'root' } as const
  assert.deepEqual(closeTargetIds(state, target), ['a', 'b', 'c'])
  assert.deepEqual(closeTargetIds(state, { tabId: 'b', scope: 'others' }), ['a', 'c'])
  assert.deepEqual(closeTargetIds(state, { tabId: 'b', scope: 'right' }), ['c'])
  assert.deepEqual(closeTargetIds(state, { tabId: 'b', scope: 'saved' }, id => id === 'a'), ['b', 'c'])
  const closed = reduce(state, { type: 'closeTabs', group: target, ids: closeTargetIds(state, target) })
  assert.equal(closed.kinds.file.focusedGroup, 'second')
  assert.deepEqual(closed.kinds.file.layout, { type: 'group', group: 'second' })
  assert.deepEqual(Object.keys(closed.tabs), ['copy'])
  const merged = reduce(state, { type: 'place', command: { type: 'merge', ...target } })
  assert.equal(merged.kinds.file.focusedGroup, 'root')
  assert.deepEqual(merged.kinds.file.groups.root.tabs, ['a', 'b', 'c', 'copy'])
})

test('그룹 확대는 비율을 보관하고 가려진 편집기를 저장 대상으로 삼지 않는다', () => {
  const state = run(open('a'), { type: 'openBeside', kind: 'browser' }, { type: 'resizeOuter', sizes: [2, 3] })
  const target = { kind: 'browser', groupId: 'root' } as const
  const zoomed = reduce(state, { type: 'expand', target })
  assert.deepEqual(expandedGroup(zoomed), target)
  assert.equal(visibleEditorTab(zoomed), undefined)
  assert.deepEqual(zoomed.outer.split, state.outer.split)
  const restored = reduce(zoomed, { type: 'expand' })
  assert.deepEqual(restored.outer.split?.sizes, [2, 3])
  assert.equal(visibleEditorTab(restored)?.id, 'a')
})

test('같은 그룹에서 미리보기 탭을 재정렬할 때 고정 상태를 유지한다', () => {
  const state = run(open('preview', true), open('saved'))
  const moved = reduce(state, { type: 'place', command: { type: 'insert', kind: 'file', group: 'root', id: 'preview', index: 1 } })
  assert.deepEqual(moved.kinds.file.groups.root.tabs, ['saved', 'preview'])
  assert.deepEqual(moved.tabs.preview, state.tabs.preview)
})

test('Git 비교 제목은 선택한 비교 범위를 따른다', () => {
  const branch = { repo: '.', path: 'readme.md', staged: true }
  assert.equal(gitDiffLabel({ ...branch, indexOnly: true }), 'HEAD ↔ 스테이징본')
  assert.equal(gitDiffLabel({ ...branch, staged: false }), '스테이징본 ↔ 작업 파일')
  assert.equal(gitDiffLabel(branch), 'HEAD ↔ 작업 파일')
})

test('따라보기 파일 편집은 표시된 AI 작업 Diff와 연결한다', () => {
  const state = run(open('same.md'), openFollowDiff, { type: 'openBeside', kind: 'file' })
  assert.equal(followDiffVisible(state), true)
  const removed = reduce(state, { type: 'place', command: { type: 'removeKind', kind: 'diff' } })
  assert.equal(followDiffVisible(removed), false)
})

test('picking a hidden kind swaps only the pane that holds the bookmarks', () => {
  const split = reduce(initialWorkspace(), { type: 'place', command: { type: 'beside', kind: 'preview', anchor: 'diff' } })
  const picked = reduce(split, { type: 'selectKind', kind: 'file', inPane: true })
  assert.deepEqual(picked.outer.split?.order, ['file', 'preview'])
  assert.equal(picked.outer.active, 'file')
  assert.equal(picked.outer.split?.solo, 'preview')
  assert.deepEqual(reduce(split, { type: 'selectKind', kind: 'file' }).outer, { active: 'file' })
  // A saved layout from before bookmarks followed panes has no solo.
  const saved = { ...split, outer: { active: 'diff' as const, split: { dir: 'row' as const, order: ['preview' as const, 'diff' as const], sizes: [1, 1] } } }
  assert.deepEqual(reduce(saved, { type: 'selectKind', kind: 'browser', inPane: true }).outer.split?.order, ['preview', 'browser'])
})

test('탭 설명은 저장된 키를 바꾸지 않고 한울 언어로 보인다', () => {
  const hints = () => [['diff', FOLLOW_DIFF_KEY], ['diff', pinnedFollowDiffKey('src/a.ts')], ['diff', '작업 파일:src/a.ts'],
    ['diff', 'src/a.ts (스테이징됨)'], ['diff', 'src/a.ts (작업 트리)'], ['file', 'AI 작업:memo.txt']].map(([kind, key]) => tabTooltip({ kind, key } as Parameters<typeof tabTooltip>[0]))
  assert.deepEqual(hints(), ['따라보기', 'AI 작업:src/a.ts', '작업 파일:src/a.ts', 'src/a.ts (스테이징됨)', 'src/a.ts (작업 트리)', 'AI 작업:memo.txt'])
})

test('좁은 편집기와 Preview는 그룹 메뉴에 파일·확대·닫기 동작을 공유한다', () => {
  const src = readFileSync(new URL('../src/renderer/src/workspace/Workspace.tsx', import.meta.url), 'utf8')
  assert.match(src, /actions = groupActions\(target\)/)
  assert.match(src, /menu\.compact[\s\S]*?groupActions\(menu\)[\s\S]*?\[\.\.\.files, expand, close\]\.map/)
  assert.match(src, /target\.kind === 'preview' \? ' folded-only'/)
  assert.equal(src.match(/translate\('workspace:splitLeft'\)/g)?.length, 1)
})
