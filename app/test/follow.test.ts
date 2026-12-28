import './helpers/i18n'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import type { editor } from 'monaco-editor'
import type { Api } from '../src/shared/ipc-types'
import { openProjectResult } from '../src/main/browser/openResult'
import { comparisonLabel } from '../src/renderer/src/follow/comparisonLabel'
import { worktreeDiffRequest } from '../src/main/git/worktreeDiffRequest'
import { startWatch, type WatchSignal } from '../src/main/projects/watchCore'
import {
  codeFile, createDiffEditorCache, firstChangedLine, FOLLOW_DIFF_KEY, FOLLOW_TURN_SETTLE_MS, followDelay, latestFile, readFollowDiff, readTurnComparison,
  followFileComparison, pinnedFollowDiffKey, readTurnGitStatus, recordChange, releaseDiffModels, trackedChange, type ChangedFile
} from '../src/renderer/src/follow/changes'
import { initialWorkspace, migrateWorkspace, workspaceReducer, type Action } from '../src/renderer/src/workspace/store'
import { activityContentName, activityTab, activityTabs } from '../src/renderer/src/workspace/activityTabs'
import { followDiffVisible } from '../src/renderer/src/workspace/activeFile'
import { addBrowserView, removeBrowserView } from '../src/renderer/src/workspace/browserViews'
import type { WorkspaceState } from '../src/renderer/src/workspace/types'
import { FILE_PREVIEW_ID } from '../src/renderer/src/preview/files'

test('AI 작업 하위 탭은 파일명과 페이지 제목을 표시한다', () => {
  assert.equal(activityContentName('diff', { key: FOLLOW_DIFF_KEY, title: 'AI 작업' }, 'src/App.tsx'), 'App.tsx')
  assert.equal(activityContentName('preview', { key: 'docs\\readme.md', title: 'Preview' }), 'readme.md')
  assert.equal(activityContentName('browser', { key: 'https://example.test/', title: 'Example' }), 'Example')
  assert.equal(activityContentName('browser', { key: 'https://example.test/', title: '' }), 'https://example.test/')
  for (const { kind } of activityTabs) assert.equal(activityContentName(kind), undefined)
  assert.equal(activityContentName('diff', { key: FOLLOW_DIFF_KEY, title: 'AI 작업' }), undefined)
})

test('AI 작업은 세 하위 탭의 순서와 종류별 내용 한 개를 유지한다', () => {
  let state = initialWorkspace()
  const dispatch = (a: Action) => { state = workspaceReducer(state, a) }
  const open = (id: string, key: string, view?: 'preview' | 'browser') =>
    dispatch({ type: 'open', id, tab: { kind: 'activity', key, title: key, state: view ? { view } : undefined },
      options: { background: true } })
  assert.deepEqual(activityTabs.map(tab => tab.label), ['Diff', 'Preview', '브라우저', '애드온'])
  dispatch({ type: 'selectKind', kind: 'activity' })
  open('diff', FOLLOW_DIFF_KEY)
  open('preview', 'one.md', 'preview')
  open('browser', 'https://example.test/', 'browser')
  open('second-browser', 'https://example.test/two', 'browser')
  assert.equal(followDiffVisible(state), true)
  assert.equal(activityTab(state, 'browser')?.id, 'browser')
  assert.equal(activityTab(state, 'browser')?.key, 'https://example.test/two')
  assert.deepEqual(state.kinds.activity.groups.root.tabs, ['diff', 'preview', 'browser'])
  dispatch({ type: 'reorderActivity', source: 'browser', target: 'diff', after: false })
  dispatch({ type: 'close', id: 'preview' })
  assert.equal(activityTab(state, 'preview'), undefined)
  assert.deepEqual(state.activityOrder, ['browser', 'diff', 'preview', 'addon'])
  assert.deepEqual(migrateWorkspace({ ...state, activityOrder: ['browser', 'diff', 'preview'] }).activityOrder, state.activityOrder)
  assert.deepEqual(migrateWorkspace(state).activityOrder, state.activityOrder)
  open('third-preview', 'three.md', 'preview')
  assert.deepEqual(state.kinds.activity.groups.root.tabs, ['diff', 'browser', 'third-preview'])
  dispatch({ type: 'open', id: 'direct', tab: { kind: 'activity', key: 'https://example.test/live', title: 'live',
    state: { view: 'browser', url: 'https://example.test/live', sourceUrl: 'https://example.test/live' } }, options: { background: true } })
  dispatch({ type: 'updateBrowser', id: 'browser', url: 'https://example.test/stale', sourceUrl: 'https://example.test/two' })
  assert.equal(activityTab(state, 'browser')?.key, 'https://example.test/live')
  dispatch({ type: 'updateBrowser', id: 'browser', title: 'Live page', sourceUrl: 'https://example.test/live' })
  assert.equal(activityTab(state, 'browser')?.title, 'Live page')
  dispatch({ type: 'open', id: 'reopen', tab: { kind: 'activity', key: 'https://example.test/live', title: 'https://example.test/live',
    state: { view: 'browser', url: 'https://example.test/live', sourceUrl: 'https://example.test/live' } }, options: { background: true } })
  assert.equal(activityTab(state, 'browser')?.title, 'Live page')
  assert.equal(state.outer.active, 'activity')
  dispatch({ type: 'activate', id: 'diff' })
  dispatch({ type: 'close', id: 'browser' })
})

test('AI 작업 옆 탭 열기는 기존 칸의 방향과 크기를 유지한다', () => {
  let state = initialWorkspace()
  const dispatch = (a: Action) => { state = workspaceReducer(state, a) }
  dispatch({ type: 'openBeside', kind: 'browser', anchor: 'activity', side: 'top' })
  dispatch({ type: 'resizeOuter', sizes: [2, 3] })
  dispatch({ type: 'expand', target: { kind: 'activity', groupId: 'root' } })
  const preview = { key: 'readme.md', title: 'readme.md', state: { format: 'markdown' } }
  dispatch({ type: 'showPreview', beside: 'activity', tab: preview })
  assert.deepEqual(state.outer.split?.order, ['preview', 'activity'])
  assert.deepEqual(state.outer.split?.sizes, [2, 3])
  assert.equal(state.outer.split?.dir, 'column')
  assert.equal(state.expanded, undefined)
  dispatch({ type: 'showPreview', beside: 'activity', tab: preview })
  assert.deepEqual(state.outer.split?.order, ['preview', 'activity'])
  assert.equal(state.tabs[FILE_PREVIEW_ID].key, 'readme.md')
})

test('기존 앱 공통 따라보기 설정은 이전용으로 읽는다', () => {
  const source = readFileSync(new URL('../src/main/ipc.ts', import.meta.url), 'utf8')
  const body = source.slice(source.indexOf("'settings.follow':"), source.indexOf("'settings.shortcuts':"))
  const settings = new Map<string, string>()
  const follow = new Function('db', 'readSetting', `return ({ ${body} })['settings.follow']`)(
    settings, (db: typeof settings, key: string) => db.get(key)
  ) as (enabled?: boolean) => boolean

  assert.equal(follow(false), true)
  assert.equal(settings.has('follow'), false)
  settings.set('follow', 'off')
  assert.equal(follow(true), false)
  assert.equal(settings.get('follow'), 'off')
})

test('이전 앱 공통 꺼짐과 프로젝트 체크를 옮기고 프로젝트별로 다시 켠다', t => {
  const { readActivitySettings, saveActivitySettings, toggleActivitySettings } =
    require('../src/renderer/src/follow/activityKinds') as typeof import('../src/renderer/src/follow/activityKinds')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = new Map<string, string>([
    ['hanul.activityKinds.old', JSON.stringify({ diff: true, preview: false, browser: true })]
  ])
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value)
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const off = { diff: false, preview: false, browser: false }
  const mixed = { ...off, preview: true }
  storage.set('hanul.activityKinds.three', JSON.stringify({ kinds: off, previous: mixed }))
  assert.deepEqual(readActivitySettings('three', true).settings, {
    kinds: { ...off, addon: false }, previous: { ...mixed, addon: true }
  })
  const { settings, migrate } = readActivitySettings('old', false)
  assert.equal(migrate, true)
  assert.deepEqual(settings.kinds, { diff: false, preview: false, browser: false, addon: false })
  saveActivitySettings('old', settings, '이전 설정 이전')
  const enabled = toggleActivitySettings(readActivitySettings('old', false).settings)
  assert.deepEqual(enabled.kinds, { diff: true, preview: false, browser: true, addon: true })
  saveActivitySettings('old', enabled, '눈 버튼')
  assert.deepEqual(readActivitySettings('old', false), { settings: enabled })
  assert.deepEqual(readActivitySettings('other', false).settings.kinds, settings.kinds)
  assert.deepEqual(toggleActivitySettings({ kinds: settings.kinds }).kinds, { diff: true, preview: true, browser: true, addon: true })
})

test('빌드 출력과 로그를 건너뛰고 파일 변경만 센다', () => {
  for (const path of ['.git/HEAD', 'app/NODE_MODULES/a.ts', 'app/dist/main.js', 'build/out.js', 'logs/code.ts', 'src/run.log.1']) {
    assert.equal(trackedChange(path, 'change'), false, path)
  }
  assert.equal(trackedChange('src', 'addDir'), false)
  assert.equal(trackedChange('nested\\.git\\config', 'change'), false)
  assert.equal(trackedChange('app/.tmp-test/mcp-bridge.json', 'add', true), false)
  assert.equal(trackedChange('src/main.ts', 'unlink'), true)
  assert.equal(codeFile('infra/Dockerfile'), true)
  assert.equal(codeFile('docs/screen.png'), false)
})

test('감시기는 루트·중첩 gitignore 규칙과 변경을 반영하고 삭제에도 표시를 유지한다', { timeout: 10_000 }, async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'hanul-follow-ignore-'))
  for (const folder of ['app/.tmp-test', 'app/src', 'probe/nested/out']) mkdirSync(path.join(root, folder), { recursive: true })
  writeFileSync(path.join(root, '.gitignore'), '.tmp-test/\n/root-only.json\nprobe/**/out/\n')
  writeFileSync(path.join(root, 'app/src/.gitignore'), '*.json\n!keep.json\n')
  const events: WatchSignal[] = []
  const stop = startWatch(root, signal => events.push(signal))
  t.after(async () => { await stop(); rmSync(root, { recursive: true, force: true }) })
  const waitFor = async (find: () => boolean) => {
    for (let tries = 0; tries < 200 && !find(); tries++) await new Promise(resolve => setTimeout(resolve, 25))
    assert.ok(find(), '감시 이벤트가 도착해야 한다')
  }
  await waitFor(() => events.some(e => e.type === 'ready'))
  const expected = new Map([
    ['app/.tmp-test/mcp-bridge.json', true], ['root-only.json', true], ['app/root-only.json', false],
    ['app/src/.hidden.json', true], ['app/src/keep.json', false], ['probe/nested/out/generated.ts', true]
  ])
  for (const file of expected.keys()) writeFileSync(path.join(root, file), '{}')
  const find = (file: string, kind: 'add' | 'change' | 'unlink') =>
    events.find(e => e.type === 'fs' && e.kind === kind && e.relPath === file)
  await waitFor(() => [...expected.keys()].every(file => !!find(file, 'add')))
  for (const [file, ignored] of expected) {
    const event = find(file, 'add')
    assert.equal(event?.type === 'fs' && !!event.gitIgnored, ignored, file)
  }
  const deleted = 'app/.tmp-test/mcp-bridge.json'
  rmSync(path.join(root, deleted))
  await waitFor(() => !!find(deleted, 'unlink'))
  const event = find(deleted, 'unlink')
  assert.ok(event?.type === 'fs' && event.gitIgnored)
  writeFileSync(path.join(root, '.gitignore'), '*.ts\n')
  await waitFor(() => !!find('.gitignore', 'change'))
  writeFileSync(path.join(root, 'app/src/new.ts'), 'export {}')
  await waitFor(() => !!find('app/src/new.ts', 'add'))
  const fresh = find('app/src/new.ts', 'add')
  assert.ok(fresh?.type === 'fs' && fresh.gitIgnored)
})

test('따라보기는 읽기 전에 사라진 파일을 건너뛰고 실제 읽기 오류와 의도한 삭제는 구분한다', async () => {
  const calls: string[] = []
  let readError: string | undefined = 'ENOENT: no such file or directory'
  const request = { repo: '.', path: 'src/test.ts', staged: true }
  const invoke = (async (channel: string) => {
    calls.push(channel)
    if (channel === 'fs.read') {
      if (readError) throw new Error(readError)
      return { text: 'working version', encoding: 'utf8' }
    }
    if (channel === 'git.diffFile') return request
    if (channel === 'git.diff') return { original: 'HEAD version', modified: '' }
    assert.fail(channel)
  }) as Api['invoke']
  const file: ChangedFile = { path: request.path, kind: 'change', count: 1 }
  assert.equal(await readFollowDiff(invoke, 'project', file), null)
  assert.deepEqual(calls, ['fs.read', 'git.diffFile'])
  assert.equal(await readFollowDiff(invoke, 'project', file, 'before'), null)
  readError = 'EACCES: permission denied'
  await assert.rejects(readFollowDiff(invoke, 'project', file, 'before'), /EACCES/)
  assert.deepEqual(await readFollowDiff(invoke, 'project', { ...file, kind: 'unlink' }, 'before'), { original: 'before', modified: '' })
  readError = undefined
  assert.deepEqual(await readFollowDiff(invoke, 'project', file), { original: 'HEAD version', modified: 'working version' })
})

test('작업 시작 Git 상태는 하위 저장소와 읽기 전 변경을 구분한다', async () => {
  const reads: string[] = []
  const invoke = (async (channel: string, _project: string, file: string) => {
    if (channel === 'git.repositories') return ['.', 'pkg']
    if (channel === 'git.repoStatus') { reads.push(file); return { marks: file === 'pkg' ? [['dirty.md', ' M']] : [] } }
    if (channel === 'git.diffFile') return { repo: 'pkg', path: file.slice(4), staged: true }
    if (channel === 'git.diff') return { original: 'HEAD\n', modified: 'working\n' }
    if (channel === 'fs.read') return { text: 'working\n' }
    assert.fail(channel)
  }) as Api['invoke']
  const git = await readTurnGitStatus(invoke, 'project')
  assert.deepEqual(reads, ['.', 'pkg'])
  const basis = { editor: new Map<string, string>(), beforeStatus: new Set(['pkg/early.md']), git }
  const compare = (name: string) => readTurnComparison(invoke, 'project', { path: `pkg/${name}`, count: 1, kind: 'change' }, basis, { knownOnly: true })
  assert.equal(await compare('dirty.md'), null)
  assert.equal(await compare('early.md'), null)
  assert.deepEqual(await compare('clean.md'), { original: 'HEAD\n', modified: 'working\n', label: 'taskStart' })
  assert.equal(comparisonLabel('taskStart'), '작업 시작 전 ↔ 지금')
  assert.equal(comparisonLabel('작업 시작 전 ↔ 지금'), '작업 시작 전 ↔ 지금', '이전에 저장한 이름도 읽는다')
  const dirty = await readTurnComparison(invoke, 'project', { path: 'pkg/dirty.md', count: 1, kind: 'change' }, basis)
  assert.match(comparisonLabel(dirty!.label), /^Git 기준/)
})

test('따라가기: 사용자가 고른 보기 방식과 편집 화면을 유지하고, 변경 파일과 Git 줄 수를 갱신한다', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = performance.now()
  t.mock.method(performance, 'now', () => now)
  const react = require('react')
  const slots: unknown[] = []
  const effects = new Map<number, { deps: unknown[]; cleanup?: () => void }>()
  let slot = 0
  let commit: (() => void)[] = []
  // 훅의 상태 변경을 모아 아래 flush에서 렌더링과 효과를 실행한다.
  t.mock.method(react, 'useRef', (value: unknown) => {
    const index = slot++
    return slots[index] ?? (slots[index] = { current: value })
  })
  t.mock.method(react, 'useState', (value: unknown) => {
    const index = slot++
    if (!(index in slots)) slots[index] = typeof value === 'function' ? value() : value
    return [slots[index], (next: unknown) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next }]
  })
  t.mock.method(react, 'useEffect', (effect: () => (() => void) | undefined, deps?: unknown[]) => {
    const index = slot++
    const previous = effects.get(index)
    if (deps && previous?.deps.length === deps.length && previous.deps.every((dep, i) => Object.is(dep, deps[i]))) return
    commit.push(() => { previous?.cleanup?.(); effects.set(index, { deps: deps ?? [], cleanup: effect() }) })
  })
  t.mock.method(react, 'useEffectEvent', (fn: unknown) => fn)
  t.mock.method(react, 'useCallback', (fn: unknown) => fn)
  t.mock.method(react, 'useReducer', () => [state, dispatch])
  t.mock.method(react, 'useSyncExternalStore', (_: unknown, snapshot: () => unknown) => snapshot())
  let sendChat: Parameters<Api['onChatEvent']>[0]
  let sendFs: Parameters<Api['onFsChanged']>[0]
  let sendRun!: Parameters<Api['onAddonRun']>[0]
  let sendBrowser!: Parameters<Api['onBrowser']>[0]
  let replyResult: (id: string | null) => void
  const keydown = new Set<(event: KeyboardEvent) => void>()
  let releasePick: (diff: { original: string; modified: string }) => void
  let releaseFrame!: (frame: { image: string; title: string; url: string }) => void
  const reads: string[] = []
  const gitReads: unknown[] = []
  const files = new Map([['early.ts', 'early\n'], ['last.md', 'last\n'], ['second.md', 'second\n'],
    ['team.ts', 'teammate edit\n']])
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = new Map<string, string>()
  const workspaceSaves = new Map<string, ReturnType<typeof initialWorkspace>>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key)
  } })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    addEventListener: (name: string, handler: (e: KeyboardEvent) => void) => { if (name === 'keydown') keydown.add(handler) },
    removeEventListener: (name: string, handler: (e: KeyboardEvent) => void) => { if (name === 'keydown') keydown.delete(handler) },
    api: {
    onChatEvent: (listener: typeof sendChat) => { sendChat = listener; return () => {} },
    onFsChanged: (listener: typeof sendFs) => { sendFs = listener; return () => {} },
    onAddonRun: (listener: typeof sendRun) => { sendRun = listener; return () => {} },
    onBrowser: (listener: typeof sendBrowser) => { sendBrowser = listener; return () => {} },
    async invoke(channel: string, _project: string, file: string | { path: string }) {
      if (channel === 'workspace.state') return workspaceSaves.get(_project)
      if (channel === 'workspace.setState') return
      if (channel === 'browser.resultOpened') return replyResult(file as string)
      if (channel === 'browser.followFrame') return new Promise(resolve => { releaseFrame = resolve })
      if (channel === 'fs.resolve') return { relPath: file, outside: false }
      if (channel === 'browser.file') return { mime: 'image/png' }
      if (channel === 'settings.follow') return true
      if (channel === 'follow.activeLead') return undefined
      if (channel === 'chat.snapshot') return { active: false }
      if (channel === 'git.repositories') return ['.']
      if (channel === 'git.repoStatus') return { marks: [] }
      if (channel === 'git.diffFile') return { repo: '.', path: file, staged: true }
      if (channel === 'git.diff') {
        gitReads.push(file)
        if (typeof file !== 'string' && file.path === 'pick.md') return new Promise(resolve => { releasePick = resolve })
        return { original: 'before\n', modified: 'ignored\n' }
      }
      if (channel === 'fs.read' && typeof file === 'string') {
        reads.push(file)
        if (!files.has(file)) throw new Error('바이너리')
        return { text: files.get(file) }
      }
      assert.fail(channel)
    }
  } } })
  t.after(() => {
    for (const { cleanup } of effects.values()) cleanup?.()
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const { useFollow } = require('../src/renderer/src/follow/useFollow')
  const { useFileWorkspace } = require('../src/renderer/src/workspace/useFileWorkspace')
  const { useFollowDiff } = require('../src/renderer/src/follow/diffTabs')
  type Group = { id: string; title: string; files: readonly ChangedFile[]; team: boolean }
  let state = initialWorkspace()
  let gitVisible = false
  let project = 'p'
  let conversation = 'c'
  let projectWide = false
  const dispatch = (action: Action) => { state = workspaceReducer(state, action) }
  const interaction = { current: null }
  const editorFile = { id: 'note', relPath: 'note.md', name: 'note.md', projectId: 'p', dirty: true }
  const models = { tabs: [editorFile], models: { current: new Map() }, viewStates: { current: new Map() },
    getTab: (id: string) => id === editorFile.id ? editorFile : undefined, dirtyVersion: (id: string) => id === editorFile.id ? 1 : undefined,
    setUnsupported: () => {}, setActiveId: () => {}, dispose: () => {} }
  let tabs: ReturnType<typeof useFileWorkspace>
  const render = () => {
    slot = 0
    commit = []
    tabs = useFileWorkspace(project, assert.fail, models, undefined, interaction)
    const follow = useFollow({ ...tabs, workspace: {
      ...tabs.workspace, open: (tab: Extract<Action, { type: 'open' }>['tab'], options: Extract<Action, { type: 'open' }>['options']) =>
        dispatch({ type: 'open', tab, id: tab.key === FOLLOW_DIFF_KEY ? 'follow' : tab.key, options })
    } }, project, projectWide ? undefined : conversation, projectWide ? undefined : conversation, (id: string) => id, gitVisible, projectWide)
    interaction.current = follow
    commit.forEach(effect => effect())
    return follow
  }
  const flush = async () => { await new Promise<void>(resolve => setImmediate(resolve)); return render() }
  const chat = (active: boolean, projectId = project, conversationId = conversation) =>
    sendChat({ conversationId, projectId, event: { t: 'turnState', active }, version: 0 })
  const team = (taskId: string, taskTitle: string, event: Parameters<typeof sendChat>[0]['event'], projectId = project, conversationId = conversation) =>
    sendChat({ conversationId, projectId, taskId, taskTitle, event, version: 0,
      projectFile: event.t === 'file' ? event.path : undefined })
  const fs = (relPath: string, kind: ChangedFile['kind'] = 'change') => sendFs({ projectId: 'p', relPath, kind } as Parameters<typeof sendFs>[0])
  render()
  await flush()
  // AI 도구 요청 전부터 AI 작업 탭을 열어 둔다.
  dispatch({ type: 'open', id: 'follow', tab: { kind: 'activity', key: FOLLOW_DIFF_KEY, title: 'AI 작업' }, options: { preview: true } })
  let follow = render()
  // Preview가 없을 때 상위 탭을 누르는 것은 보기 방식을 고른 것이 아니다.
  for (const kind of ['preview', 'diff'] as const) {
    tabs!.selectWorkspaceKind(kind)
    const idleFollow = render()
    assert.equal(idleFollow.active, false, 'AI 작업 탭이 안 보이면 작업 중이 아니어도 꺼짐이다')
    assert.deepEqual(idleFollow.kinds, { diff: true, preview: true, browser: true, addon: true })
    assert.equal(state.outer.active, kind)
  }
  assert.equal(storage.size, 0)
  tabs!.selectWorkspaceKind('activity')
  assert.equal(render().active, true)
  chat(true)
  await flush()
  const openResult = (file: string, command: 'open_preview' | 'open_url' = 'open_preview') => openProjectResult(command, file, false, project, {
    windows: [{ id: 1 }], advanced: () => true,
    preview: async (_, path) => ({ path, format: 'markdown', outside: false }),
    external: async () => assert.fail('unexpected external browser'),
    open: async (_, target) => new Promise<string>(resolve => {
      replyResult = id => { assert.ok(id); resolve(id) }
      sendBrowser({ type: 'openResult', source: 'ai', projectId: project, target, requestId: file, expiresAt: Date.now() + 5000 })
    })
  })
  const tabIdOf = (result: Awaited<ReturnType<typeof openResult>>) => 'tabId' in result ? result.tabId : undefined
  const aiPreview = openResult('last.md')
  await flush()
  render()
  const previewId = tabIdOf(await aiPreview)!
  assert.equal(state.tabs[previewId].kind, 'activity')
  assert.equal(state.tabs[previewId].key, 'last.md')
  assert.equal(state.outer.active, 'activity')
  assert.deepEqual(render().kinds, { diff: true, preview: true, browser: true, addon: true })
  assert.equal(storage.size, 0)
  const run = { projectId: project, conversationId: 'worker', runId: 'run', id: 'script', name: '실행' }
  const result = { output: 'ok', error: '', stopped: false, exitCode: 0 }
  sendRun({ ...run, projectId: 'other' })
  assert.equal(activityTab(state, 'addon'), undefined)
  sendRun(run)
  assert.equal(activityTab(state, 'addon')?.key, run.runId)
  sendRun({ ...run, result })
  assert.deepEqual(activityTab(state, 'addon')?.state, { view: 'addon', run: { ...run, result } })
  dispatch({ type: 'close', id: activityTab(state, 'addon')!.id })
  sendRun({ ...run, result })
  assert.equal(activityTab(state, 'addon'), undefined)
  tabs.showSavedAddon({ id: 'saved', name: '시계' })
  const page = activityTab(state, 'addon')!
  assert.equal(page.key, 'saved')
  assert.equal(activityContentName('addon', page), '시계')
  assert.equal(activityTab(state, 'preview')?.id, previewId)
  render()
  tabs.showSavedAddon({ id: 'updated', name: '달력' })
  assert.equal(activityTab(state, 'addon')?.id, page.id)
  assert.equal(activityTab(state, 'addon')?.key, 'updated')
  dispatch({ type: 'close', id: page.id })
  render()
  fs('early.ts')
  await flush()
  await flush()
  follow = render()
  assert.equal(state.outer.split, undefined)
  dispatch({ type: 'selectKind', kind: 'file' })
  dispatch({ type: 'openBeside', kind: 'activity', anchor: 'file' })
  render()
  const splitWithPreview = state.outer.split
  const nextResult = openResult('second.md')
  await flush()
  render()
  assert.equal(tabIdOf(await nextResult), previewId)
  assert.equal(state.tabs[previewId].key, 'second.md')
  assert.equal(state.outer.split, splitWithPreview)
  assert.deepEqual(render().kinds, { diff: true, preview: true, browser: true, addon: true })
  tabs.placeWorkspace({ type: 'keepKind', kind: 'file' })
  follow = render()
  assert.equal(render().active, false)
  tabs.selectWorkspaceKind('activity')
  follow = await flush()
  assert.deepEqual(state.outer, { active: 'activity' })
  assert.equal(follow.active, true, 'AI 작업 탭으로 돌아오면 바로 켜진다')
  assert.deepEqual(follow.kinds, { diff: true, preview: true, browser: true, addon: true })
  dispatch({ type: 'selectKind', kind: 'file' })
  render()
  fs('early.ts')
  follow = await flush()
  assert.deepEqual(state.outer, { active: 'file' })
  assert.equal(follow.active, false)
  dispatch({ type: 'openBeside', kind: 'activity', anchor: 'file' })
  dispatch({ type: 'expand', target: { kind: 'file', groupId: 'root' } })
  assert.equal(render().active, false, '다른 칸을 확대해 가리면 꺼짐이다')
  tabs.dispatchAll({ type: 'expand' })
  render()
  assert.equal(render().active, true)
  const savedSplit = state.outer.split
  await tabs.closeTabs({ tabId: previewId })
  assert.equal(state.tabs[previewId], undefined)
  assert.equal(render().kinds.preview, true)
  dispatch({ type: 'closeTabs', ids: ['follow'] })
  follow = await flush()
  assert.deepEqual(state.outer.split, savedSplit)
  follow.pickGit.current({ repo: '.', path: 'pick.md', staged: true, indexOnly: true }, 'pick.md', 'HEAD ↔ 스테이징본')
  render()
  chat(false)
  t.mock.timers.tick(FOLLOW_TURN_SETTLE_MS)
  releasePick!({ original: 'old', modified: 'picked' })
  await flush()
  assert.equal(useFollowDiff('p').path, 'pick.md')
  assert.equal(comparisonLabel(useFollowDiff('p').label), 'HEAD ↔ 스테이징본')
  assert.deepEqual(gitReads.at(-1), { repo: '.', path: 'pick.md', staged: true, indexOnly: true })
  assert.equal(state.outer.active, 'activity')
  dispatch({ type: 'closeTabs', ids: ['follow'] })
  follow = render()
  follow.pickTurn.current('early.ts')
  await flush()
  assert.equal(useFollowDiff('p').path, 'early.ts')
  assert.equal(state.outer.active, 'activity')

  chat(true)
  await flush()
  fs('last.md')
  fs('gone.md', 'unlink')
  fs('binary.png')
  await flush()
  t.mock.timers.tick(500)
  assert.ok(!reads.includes('last.md'), '숨겨진 Git 탭은 변경 파일을 읽지 않음')
  gitVisible = true
  render()
  t.mock.timers.tick(500)
  follow = await flush()
  assert.deepEqual(follow.turnCounts.get('last.md'), [1, 1])
  assert.deepEqual(follow.turnCounts.get('gone.md'), [0, 1])
  fs('second.md')
  fs('gone.md', 'unlink')
  fs('binary.png')
  render()
  t.mock.timers.tick(500)
  follow = await flush()
  assert.deepEqual(follow.turnCounts.get('second.md'), [1, 1])
  assert.equal(reads.filter(file => file === 'last.md').length, 1)
  chat(false)
  t.mock.timers.tick(FOLLOW_TURN_SETTLE_MS)
  await flush()
  assert.equal(useFollowDiff('p').path, 'gone.md')
  assert.equal(useFollowDiff('p').modified, '')

  chat(true)
  await flush()
  fs('early.ts')
  fs('last.md')
  chat(false)
  t.mock.timers.tick(FOLLOW_TURN_SETTLE_MS)
  await flush()
  assert.equal(useFollowDiff('p').path, 'last.md')
  useFollowDiff('p').onPresented(true)
  const leadId = render().groups[0].id
  assert.equal(useFollowDiff('p').groupId, leadId)

  team('one', '검색 수정', { t: 'task', status: 'running' })
  team('two', '표시 수정', { t: 'task', status: 'running' })
  await flush()
  team('one', '검색 수정', { t: 'file', path: 'team.ts', change: 'edit' })
  now += 2100
  t.mock.timers.tick(2100)
  follow = await flush()
  const firstTeam = follow.groups.find((group: Group) => group.title === '검색 수정')!
  assert.equal(useFollowDiff('p').path, 'team.ts')
  assert.equal(useFollowDiff('p').groupId, firstTeam.id)
  useFollowDiff('p').onPresented(true)
  team('two', '표시 수정', { t: 'file', path: 'team.ts', change: 'edit' })
  team('one', '검색 수정', { t: 'idle', status: 'done' })
  team('two', '표시 수정', { t: 'idle', status: 'done' })
  team('two', '표시 수정', { t: 'file', path: 'last.md', change: 'edit' })
  follow = await flush()
  assert.deepEqual(follow.groups.slice(0, 3).map((group: Group) => group.files.map(file => file.path)), [
    ['last.md', 'team.ts'], ['team.ts'], ['last.md', 'early.ts']
  ])
  assert.equal(follow.groups[2].id, leadId)
  follow.pickTurn.current('team.ts', firstTeam.id)
  await flush()
  assert.equal(useFollowDiff('p').groupId, firstTeam.id)
  assert.equal(comparisonLabel(useFollowDiff('p').label), 'HEAD ↔ 작업 파일')
  assert.equal(useFollowDiff('p').modified, 'ignored\n')
  assert.deepEqual(gitReads.at(-1), { repo: '.', path: 'team.ts', staged: true })

  const beforeOtherProject = follow.groups.map((group: Group) => group.id)
  chat(true, 'other-project')
  chat(false, 'other-project')
  follow = await flush()
  assert.deepEqual(follow.groups.map((group: Group) => group.id), beforeOtherProject)
  team('two', '표시 수정', { t: 'file', path: 'late.ts', change: 'edit' })
  chat(true)
  follow = await flush()
  // 파일이 아직 안 바뀐 새 리드 묶음은 목록에 올리지 않는다
  assert.deepEqual(follow.groups.map((group: Group) => group.id), beforeOtherProject)

  team('during', '종료 직후 변경', { t: 'task', status: 'running' })
  await flush()
  fs('team.ts')
  chat(false)
  t.mock.timers.tick(FOLLOW_TURN_SETTLE_MS)
  follow = await flush()
  const newestLead = follow.groups.find((group: Group) => group.id === useFollowDiff('p').groupId)
  assert.match(newestLead.title, /^리드 작업 · /)
  assert.notEqual(newestLead.title, follow.groups.find((group: Group) => group.id === leadId).title)
  team('during', '종료 직후 변경', { t: 'file', path: 'team.ts', change: 'edit' })
  useFollowDiff('p').onPresented(true)
  follow = await flush()
  assert.equal(follow.groups.some((group: Group) => group.id === newestLead.id), false)
  const recentTeam = follow.groups[0].id
  assert.equal(useFollowDiff('p').groupId, recentTeam)

  dispatch({ type: 'openBeside', kind: 'browser', anchor: 'activity' })
  dispatch({ type: 'selectKind', kind: 'browser', inPane: true })
  const besideBrowser = (state as WorkspaceState).outer.split
  assert.deepEqual(new Set(besideBrowser?.order), new Set(['activity', 'browser']))
  follow = render()
  follow.pickTurn.current('team.ts', recentTeam)
  await flush()
  assert.deepEqual(state.outer.split, besideBrowser)
  assert.equal(state.outer.active, 'activity')
  assert.equal(activityTab(state, 'preview'), undefined, '닫은 Preview는 다른 종류의 변경으로 다시 열리지 않는다')
  assert.equal(useFollowDiff('p').groupId, recentTeam)

  chat(true)
  follow = await flush()
  assert.ok(follow.groups.some((group: Group) => group.id === recentTeam), '다음 리드 턴에도 진행 중인 팀원 작업을 유지')
  fs('team.ts')
  follow = await flush()
  assert.ok(!follow.groups.some((group: Group) => !group.team && !group.files.length), '기존 팀원이 소유한 파일은 다음 리드 턴에도 자동 배정하지 않음(빈 리드 묶음은 목록에 없음)')
  chat(false)
  t.mock.timers.tick(FOLLOW_TURN_SETTLE_MS)

  const saved = (await flush()).groups.map((group: Group) => group.id)
  conversation = 'second'
  follow = await flush()
  assert.deepEqual(follow.groups, [])
  team('during', '별도 대화 작업', { t: 'task', status: 'running' })
  team('during', '종료 직후 변경', { t: 'idle', status: 'done' }, 'p', 'c')
  follow = await flush()
  assert.deepEqual(follow.groups.map((group: Group) => group.title), ['별도 대화 작업'])
  project = 'other-project'
  conversation = 'c'
  follow = await flush()
  assert.equal(follow.groups.length, 0) // 파일이 안 바뀐 리드 묶음은 목록에 없음
  project = 'p'
  follow = await flush()
  assert.deepEqual(follow.groups.map((group: Group) => group.id), saved)
  follow.pickTurn.current('early.ts', leadId)
  await flush()
  assert.equal(useFollowDiff('p').groupId, leadId)

  chat(true)
  follow = await flush()
  tabs.selectWorkspaceKind('activity')
  render()
  sendBrowser!({ type: 'open', url: 'https://example.org/popup' })
  assert.equal(state.outer.active, 'browser')
  assert.equal(state.outer.split, undefined)
  render()
  assert.equal(render().active, false)
  tabs.selectWorkspaceKind('activity')
  await flush()
  dispatch({ type: 'openBeside', kind: 'browser', anchor: 'activity' })
  tabs.openBrowser('https://example.org')
  assert.equal(render().active, true, '나란히 보여 AI 작업 탭이 남아 있으면 켜짐이다')
  // 안 보이는 동안 바뀐 파일은 열지 않고 모아 두었다가 돌아오면 가장 최근 것을 연다
  now += 2100
  t.mock.timers.tick(2100)
  await flush()
  const shownBefore = useFollowDiff('p').path
  tabs.selectWorkspaceKind('diff')
  follow = render()
  assert.equal(follow.active, false)
  assert.equal(follow.enabled, true)
  assert.equal(follow.canFollow('preview'), false)
  tabs.showSavedAddon({ id: 'hidden', name: '메모' })
  assert.equal(activityTab(state, 'addon'), undefined)
  const regular = Object.values(state.tabs).find(tab => tab.kind === 'addon' && tab.key === 'hidden')!
  dispatch({ type: 'close', id: regular.id })
  fs('last.md')
  fs('early.ts')
  now += 2100
  t.mock.timers.tick(2100)
  await flush()
  assert.equal(useFollowDiff('p').path, shownBefore)
  tabs.selectWorkspaceKind('activity')
  render()
  now += 2100
  t.mock.timers.tick(2100)
  follow = await flush()
  assert.equal(follow.active, true)
  assert.equal(useFollowDiff('p').path, 'early.ts')
  useFollowDiff('p').onPresented(true)
  // 안 보이는 동안 턴이 끝나도 돌아오면 마지막 변경을 연다
  tabs.selectWorkspaceKind('file')
  render()
  now += 2100
  fs('last.md')
  chat(false)
  t.mock.timers.tick(FOLLOW_TURN_SETTLE_MS)
  await flush()
  assert.equal(useFollowDiff('p').path, 'early.ts')
  tabs.selectWorkspaceKind('activity')
  render()
  t.mock.timers.tick(2100)
  await flush()
  assert.equal(useFollowDiff('p').path, 'last.md')
  assert.ok(useFollowDiff('p').groupId, '끝난 턴의 비교 기준을 쓴다')
  useFollowDiff('p').onPresented(true)
  // 숨긴 채 다음 턴이 시작돼도 변경을 만든 턴의 원본으로 비교한다.
  tabs.selectWorkspaceKind('file')
  render()
  files.set('note.md', '수정 후')
  models.models.current.set(editorFile.id, { diskText: '첫 턴 시작 전' })
  chat(true)
  await flush()
  fs('note.md')
  chat(false)
  t.mock.timers.tick(FOLLOW_TURN_SETTLE_MS)
  follow = await flush()
  const changedTurn = follow.groups[0].id
  models.models.current.set(editorFile.id, { diskText: '수정 후' })
  chat(true)
  await flush()
  assert.equal(useFollowDiff('p').path, 'last.md')
  tabs.selectWorkspaceKind('activity')
  render()
  await flush()
  assert.equal(useFollowDiff('p').path, 'note.md')
  assert.equal(useFollowDiff('p').groupId, changedTurn)
  assert.equal(useFollowDiff('p').original, '첫 턴 시작 전')
  assert.equal(useFollowDiff('p').modified, '수정 후')
  useFollowDiff('p').onPresented(true)
  tabs.selectWorkspaceKind('file')
  render()
  fs('early.ts')
  files.set('hidden.ts', '팀원 수정')
  team('hidden-team', '숨긴 동안 작업', { t: 'file', path: 'hidden.ts', change: 'edit' })
  chat(false)
  t.mock.timers.tick(FOLLOW_TURN_SETTLE_MS)
  follow = await flush()
  const hiddenTeam = follow.groups[0].id
  chat(true)
  await flush()
  tabs.selectWorkspaceKind('activity')
  now += 2100
  render()
  await flush()
  assert.equal(useFollowDiff('p').path, 'hidden.ts')
  assert.equal(useFollowDiff('p').groupId, hiddenTeam)
  useFollowDiff('p').onPresented(true)
  team('hidden-team', '숨긴 동안 작업', { t: 'idle', status: 'done' })
  models.models.current.delete(editorFile.id)
  chat(false)
  t.mock.timers.tick(FOLLOW_TURN_SETTLE_MS)
  await flush()
  // 안 보일 때 Git 목록에서 고른 비교는 그 전에 바뀐 파일이 덮지 않는다
  chat(true)
  await flush()
  tabs.selectWorkspaceKind('file')
  render()
  fs('team.ts')
  await flush()
  render().pickGit.current({ repo: '.', path: 'early.ts', staged: false }, 'early.ts', 'HEAD ↔ 작업 파일')
  await flush()
  now += 2100
  t.mock.timers.tick(2100)
  await flush()
  assert.equal(render().active, true)
  assert.equal(useFollowDiff('p').path, 'early.ts')
  assert.equal(comparisonLabel(useFollowDiff('p').label), 'HEAD ↔ 작업 파일')
  chat(false)
  t.mock.timers.tick(FOLLOW_TURN_SETTLE_MS)
  await flush()

  const beforeLimit = render().groups.map((group: Group) => group.id)
  for (let index = 1; index <= 11; index++) {
    team(`running-${index}`, `실행 ${index}`, { t: 'task', status: 'running' })
    if (beforeLimit.length + index === 11) {
      follow = await flush()
      assert.deepEqual(follow.groups.slice(index).map((group: Group) => group.id), beforeLimit.slice(0, -1))
    }
  }
  follow = await flush()
  assert.deepEqual(follow.groups.map((group: Group) => group.title),
    Array.from({ length: 11 }, (_, index) => `실행 ${11 - index}`))
  team('running-7', '실행 7', { t: 'idle', status: 'done' })
  team('running-7', '실행 7', { t: 'file', path: 'team.ts', change: 'edit' })
  follow = await flush()
  assert.deepEqual(follow.groups.map((group: Group) => group.title),
    ['실행 11', '실행 10', '실행 9', '실행 8', '실행 6', '실행 5', '실행 4', '실행 3', '실행 2', '실행 1'])

  follow = render()
  follow.setKind('addon', false)
  render()
  sendRun(run)
  sendRun({ ...run, result })
  tabs.showSavedAddon({ id: 'off', name: '시계' })
  assert.equal(activityTab(state, 'addon'), undefined)
  dispatch({ type: 'close', id: Object.values(state.tabs).find(tab => tab.kind === 'addon' && tab.key === 'off')!.id })
  render().setKind('addon', true)
  follow = render()
  follow.setKind('preview', false)
  assert.equal(render().kinds.preview, false)
  const ordinaryPreview = openResult('ordinary.md')
  await flush()
  render()
  assert.equal(tabIdOf(await ordinaryPreview), FILE_PREVIEW_ID)
  await tabs.closeTabs({ tabId: FILE_PREVIEW_ID })
  assert.equal(render().kinds.preview, false)

  const browserResult = openResult('https://example.test/', 'open_url')
  await flush()
  render()
  const browserId = tabIdOf(await browserResult)!
  assert.equal(state.tabs[browserId].kind, 'activity')
  assert.equal(state.tabs[browserId].key, 'https://example.test/')
  let reloads = 0
  const activityBrowser = { getWebContentsId: () => 42, reload: () => { reloads++ } } as Parameters<typeof addBrowserView>[1]
  addBrowserView(browserId, activityBrowser)
  try {
    await tabs.refreshActivityBrowser(state.tabs[browserId])
    assert.equal(reloads, 1)
  } finally {
    removeBrowserView(browserId, activityBrowser)
  }
  tabs.openActivityBrowser(state.tabs[browserId].key)
  render()
  assert.deepEqual((state as WorkspaceState).outer.split?.order, ['activity', 'browser'])
  const ordinaryBrowser = state.kinds.browser.groups.root.active!
  assert.equal(state.tabs[ordinaryBrowser].key, state.tabs[browserId].key)
  assert.equal(render().active, true)
  tabs.openActivityPreview('second.md', { format: 'markdown' })
  render()
  assert.deepEqual((state as WorkspaceState).outer.split?.order, ['activity', 'preview'])
  assert.equal(state.tabs[FILE_PREVIEW_ID].key, 'second.md')
  assert.equal(activityTab(state, 'browser')?.id, browserId)
  assert.equal(render().active, true)
  dispatch({ type: 'open', id: 'source-browser',
    tab: { kind: 'browser', key: 'https://example.test/source', title: 'source', state: { url: 'https://example.test/source' } },
    options: { background: true } })
  const sourceBrowser = { getWebContentsId: () => 41 } as Parameters<typeof addBrowserView>[1]
  addBrowserView('source-browser', sourceBrowser)
  t.after(() => removeBrowserView('source-browser', sourceBrowser))
  const olderFrame = { image: 'data:image/jpeg;base64,', title: '이전 화면', url: 'https://example.test/source' }
  render()
  sendBrowser({ type: 'followBrowser', projectId: project, contentsId: 41 })
  const newerPage = openResult('https://example.test/newer', 'open_url')
  await flush()
  render()
  assert.equal(tabIdOf(await newerPage), browserId)
  releaseFrame(olderFrame)
  await flush()
  assert.equal(state.tabs[browserId].key, 'https://example.test/newer')
  sendBrowser({ type: 'followBrowser', projectId: project, contentsId: 41 })
  await tabs.closeTabs({ tabId: browserId })
  releaseFrame(olderFrame)
  await flush()
  assert.equal(state.tabs[browserId], undefined)
  assert.equal(activityTab(state, 'browser'), undefined)
  assert.equal(render().kinds.browser, true)
  const nextPage = openResult('https://example.test/next', 'open_url')
  await flush()
  render()
  assert.equal(state.tabs[tabIdOf(await nextPage)!].kind, 'activity')

  // 사용자가 누른 대화 링크는 따라보는 중에도 자기 탭에서 앞에 열린다.
  const activityPage = activityTab(state, 'browser')?.key
  for (const target of [{ kind: 'browser', url: 'https://example.test/clicked' }, { kind: 'preview', path: 'clicked.md', format: 'markdown', outside: false }] as const) {
    assert.equal(render().active, true)
    const opened = new Promise<string | null>(resolve => { replyResult = resolve })
    sendBrowser({ type: 'openResult', source: 'user', projectId: project, target, requestId: target.kind, expiresAt: Date.now() + 5000 })
    await flush()
    render()
    const id = await opened
    assert.equal(state.tabs[id!].kind, target.kind)
    assert.equal(state.outer.active, target.kind)
    assert.equal(activityTab(state, 'browser')?.key, activityPage)
    tabs.selectWorkspaceKind('activity')
  }
  await tabs.closeTabs({ tabId: FILE_PREVIEW_ID })
  assert.equal(render().active, true)

  const savedProject = project
  project = 'saved-preview'
  storage.set(`hanul.followPreview.${project}`, 'preview')
  await flush()
  assert.deepEqual(render().kinds, { diff: false, preview: true, browser: true, addon: true })
  project = savedProject
  await flush()
  assert.deepEqual(render().kinds, { diff: true, preview: false, browser: true, addon: true })

  follow = render()
  follow.toggle()
  follow = render()
  assert.equal(follow.enabled, false)
  assert.deepEqual(follow.kinds, { diff: false, preview: false, browser: false, addon: false })
  project = 'saved-preview'
  follow = await flush()
  assert.equal(follow.enabled, true)
  project = savedProject
  follow = await flush()
  assert.equal(follow.enabled, false)
  follow.toggle()
  follow = render()
  assert.deepEqual(follow.kinds, { diff: true, preview: false, browser: true, addon: true })
  follow.setKind('diff', false)
  render().setKind('browser', false)
  assert.equal(render().enabled, true)
  render().setKind('addon', false)
  assert.equal(render().enabled, false)
  render().toggle()
  follow = render()
  assert.deepEqual(follow.kinds, { diff: true, preview: false, browser: true, addon: true })

  follow.pickGit.current({ repo: '.', path: 'early.ts', staged: false }, 'early.ts', 'HEAD ↔ 작업 파일')
  await flush()
  const comparison = followFileComparison(useFollowDiff('p'))
  tabs.openFromActivity({ kind: 'diff', key: pinnedFollowDiffKey(comparison.path), title: 'early.ts', state: comparison })
  render()
  assert.equal(render().active, true)
  assert.equal((state as WorkspaceState).outer.split?.order.find(kind => kind !== 'activity'), 'diff')
  const pinned = Object.values(state.tabs).find(tab => tab.kind === 'diff' && tab.pinned)!
  assert.deepEqual(pinned.state, { type: 'follow-file', path: 'early.ts', label: 'HEAD ↔ 작업 파일', original: 'before\n', modified: 'ignored\n' })

  tabs.selectWorkspaceKind('activity')
  render()
  chat(true)
  await flush()
  now += 2100
  fs('team.ts')
  await flush()
  assert.equal(useFollowDiff('p').path, 'team.ts')
  assert.deepEqual(state.tabs[pinned.id], pinned)
  assert.equal(state.kinds.activity.groups.root.active, 'follow')
  useFollowDiff('p').onPresented(true)
  files.set('early.ts', 'updated\n')
  fs('early.ts')
  await flush()
  assert.equal(useFollowDiff('p').path, 'team.ts')
  const updated = state.tabs[pinned.id]
  assert.equal((updated.state as { modified: string }).modified, 'updated\n')
  assert.equal(updated.key, pinned.key)
  assert.equal(updated.pinned, true)
  now += 2100
  t.mock.timers.tick(2100)
  await flush()
  assert.equal(useFollowDiff('p').path, 'early.ts')
  assert.equal(useFollowDiff('p').modified, 'updated\n')

  workspaceSaves.set(project, JSON.parse(JSON.stringify(state)))
  chat(false)
  team('during', '별도 대화 작업', { t: 'idle', status: 'done' }, project, 'second')
  for (let index = 1; index <= 11; index++) {
    if (index !== 7) team(`running-${index}`, `실행 ${index}`, { t: 'idle', status: 'done' })
  }
  project = 'saved-preview'
  await flush()
  project = savedProject
  await flush()
  assert.equal(state.tabs.follow, undefined)
  assert.deepEqual(state.tabs[pinned.id], updated)

  // 프로젝트 전체를 따라갈 때도 보이는지로만 정한다.
  projectWide = true
  await flush()
  chat(true, project, 'paused-project')
  team('parallel-team', '다른 대화 팀원', { t: 'task', status: 'running' }, project, 'parallel-conversation')
  tabs.selectWorkspaceKind('file')
  assert.equal(render().active, false)
  chat(false, project, 'paused-project')
  team('parallel-team', '다른 대화 팀원', { t: 'idle', status: 'done' }, project, 'parallel-conversation')
  assert.equal(render().active, false, '작업이 끝나도 탭이 안 보이면 꺼짐이다')
  tabs.selectWorkspaceKind('activity')
  assert.equal(render().active, true)
  chat(true, project, 'next-project-work')
  follow = await flush()
  assert.equal(follow.active, true)
  fs('team.ts')
  follow = await flush()
  assert.equal(follow.active, true)
  assert.equal(useFollowDiff(project).path, 'team.ts')
})

test('파일별 횟수와 마지막 변경을 모으고 가장 최근에 남아 있는 코드 파일을 고른다', () => {
  const files = new Map<string, ChangedFile>()
  recordChange(files, 'src/a.ts', 'add')
  recordChange(files, 'src/b.py', 'change')
  recordChange(files, 'src/a.ts', 'change')
  recordChange(files, 'dist/b.js', 'add')
  recordChange(files, 'docs/readme.md', 'change')
  assert.deepEqual([...files.keys()], ['src/b.py', 'src/a.ts', 'docs/readme.md'])
  assert.deepEqual(latestFile(files), { path: 'src/a.ts', kind: 'change', count: 2 })
  recordChange(files, 'src/a.ts', 'unlink')
  assert.deepEqual(files.get('src/a.ts'), { path: 'src/a.ts', kind: 'unlink', count: 3 })
  assert.equal(latestFile(files)?.path, 'src/b.py')
})

test('같은 파일은 바로 갱신하고 다른 파일은 최초 표시 후 2초까지 기다린다', () => {
  const current = { path: 'a.ts', since: 100 }
  assert.equal(followDelay(undefined, 'a.ts', 100), 0)
  assert.equal(followDelay(current, 'a.ts', 300), 0)
  assert.equal(followDelay(current, 'b.ts', 600), 1500)
  assert.equal(followDelay(current, 'b.ts', 2100), 0)
  assert.equal(followDelay(current, 'b.ts', 2300), 0)
})

test('첫 변경이 삭제뿐이어도 비교 화면에서 가리킬 줄을 고른다', () => {
  assert.equal(firstChangedLine({ modifiedStartLineNumber: 0, modifiedEndLineNumber: 0 }, 5), 1)
  assert.equal(firstChangedLine({ modifiedStartLineNumber: 2, modifiedEndLineNumber: 0 }, 5), 3)
  assert.equal(firstChangedLine({ modifiedStartLineNumber: 5, modifiedEndLineNumber: 0 }, 5), 5)
  assert.equal(firstChangedLine({ modifiedStartLineNumber: 4, modifiedEndLineNumber: 5 }, 5), 4)
})

test('편집기와 따라보기 사이를 오가고 다시 열어도 미리보기 diff 탭은 한 개다', () => {
  let workspace = initialWorkspace()
  workspace = workspaceReducer(workspace, { type: 'open', id: 'source', tab: { kind: 'file', key: 'a.ts', title: 'a.ts' } })
  const tab = { kind: 'diff' as const, key: FOLLOW_DIFF_KEY, title: '따라 보기' }
  for (const id of ['first', 'second', 'third']) {
    workspace = workspaceReducer(workspace, { type: 'open', id, tab, options: { preview: true } })
    workspace = workspaceReducer(workspace, { type: 'selectKind', kind: 'file' })
    workspace = workspaceReducer(workspace, { type: 'open', id: 'unused', tab, options: { preview: true } })
    assert.equal(workspace.outer.active, 'diff')
    assert.deepEqual(workspace.kinds.diff.groups.root.tabs, [id])
    workspace = workspaceReducer(workspace, { type: 'closeTabs', ids: [id] })
    assert.deepEqual(workspace.kinds.diff.groups.root.tabs, [])
  }
  assert.deepEqual(workspace.kinds.file.groups.root.tabs, ['source'])
})

test('diff 갱신과 반복 언마운트에서 모델을 분리한 뒤 한 번씩 정리한다', () => {
  for (let mount = 0; mount < 3; mount++) {
    let closed = false
    let model: editor.IDiffEditorModel | null = null
    const disposed: string[] = []
    const diff = {
      getModel: () => { assert.equal(closed, false); return model },
      setModel: (next: editor.IDiffEditorModel | null) => { assert.equal(closed, false); model = next }
    }
    for (const path of ['a.ts', 'a.ts', 'b.ts']) {
      const textModel = (side: string) => ({
        dispose: () => { assert.equal(model, null); disposed.push(`${path}:${side}`) }
      } as editor.ITextModel)
      diff.setModel({ original: textModel('original'), modified: textModel('modified') })
      releaseDiffModels(diff)
    }
    releaseDiffModels(diff)
    closed = true
    assert.deepEqual(disposed, ['a.ts:original', 'a.ts:modified', 'a.ts:original', 'a.ts:modified', 'b.ts:original', 'b.ts:modified'])
  }
})

test('마지막으로 만든 diff를 보관하고 두 비교 창을 닫는 순서와 관계없이 재사용한다', () => {
  for (const newestFirst of [true, false]) {
    let created = 0
    const disposed: number[] = []
    const cache = createDiffEditorCache<{ id: number; dispose(): void }>()
    const create = () => {
      const id = ++created
      return { id, dispose: () => { assert.notEqual(id, created); disposed.push(id) } }
    }
    const first = cache.acquire(create)
    const second = cache.acquire(create)
    const closeOrder = newestFirst ? [second, first] : [first, second]
    for (const diff of closeOrder) cache.release(diff)
    assert.deepEqual(disposed, [first.id])
    for (let i = 0; i < 3; i++) {
      const reopened = cache.acquire(create)
      assert.equal(reopened, second)
      cache.release(reopened)
    }
    assert.equal(created, 2)
  }
})

test('새 파일과 지워진 파일에도 가장 가까운 프로젝트 내 Git 저장소를 고른다', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hanul-follow-'))
  try {
    mkdirSync(path.join(root, 'app', '.git'), { recursive: true })
    assert.deepEqual(worktreeDiffRequest(root, 'app/src/deleted.ts'), { repo: 'app', path: 'src/deleted.ts', staged: true })
    assert.equal(worktreeDiffRequest(root, 'other.ts'), null)
    mkdirSync(path.join(root, '.git'))
    assert.deepEqual(worktreeDiffRequest(root, path.join(root, 'new.ts')), { repo: '.', path: 'new.ts', staged: true })
    assert.equal(worktreeDiffRequest(root, '../outside.ts'), null)
    assert.equal(worktreeDiffRequest(root, 'app/.git/HEAD'), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('이번 작업 줄 수: 시작 직전 내용과 지금 내용의 +추가 −삭제를 세고, 너무 크면 생략한다', async () => {
  const { lineDiffCounts } = await import('../src/renderer/src/follow/lineCounts')
  assert.deepEqual(lineDiffCounts('a\nb\nc', 'a\nb\nc'), [0, 0])
  assert.deepEqual(lineDiffCounts('a\nb\nc', 'a\nx\nb\nc'), [1, 0])
  assert.deepEqual(lineDiffCounts('a\nb\nc', 'a\nc'), [0, 1])
  assert.deepEqual(lineDiffCounts('a\nb\nc', 'a\nB\nc'), [1, 1])
  assert.deepEqual(lineDiffCounts('', 'a\nb'), [2, 0])
  assert.deepEqual(lineDiffCounts('', 'hello\n'), [1, 0])
  assert.deepEqual(lineDiffCounts('hello\n\n', 'hello\n'), [0, 1])
  assert.deepEqual(lineDiffCounts('hello', 'hello\n'), [1, 1])
  const big = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag}${i}`).join('\n')
  assert.equal(lineDiffCounts(big(3000, 'x'), big(3000, 'y')), undefined)
})

test('AI 작업은 각 종류의 파일 버튼과 메뉴 항목에 같은 동작을 사용한다', () => {
  const src = readFileSync(new URL('../src/renderer/src/workspace/ActivityWorkspace.tsx', import.meta.url), 'utf8')
  for (const key of ['openFile', 'openDiff', 'openPreview', 'openInBrowserTab', 'reloadPage', 'openInAddons'])
    assert.ok(src.includes("label: translate('"+(key === 'openFile' ? 'main:' : 'workspace:')+key+"')"))
  assert.match(src, /actions\.map[\s\S]*?onClick=\{a\.act\}[\s\S]*?actions\.map[\s\S]*?role="menuitem"[\s\S]*?setMenu\(null\); a\.act\(\)/)
})
