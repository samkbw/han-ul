import './helpers/i18n'
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
const { createElement } = React

// Node에서 렌더러의 CSS와 preload 없이 정적 마크업을 검사한다.
const previousCss = require.extensions['.css']
require.extensions['.css'] = () => undefined
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: {} } })
// tsx의 기본 JSX 변환은 React 전역을 읽는다.
const previousReact = Object.getOwnPropertyDescriptor(globalThis, 'React')
Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
const { SidebarTabs, SidebarToggle } = require('../src/renderer/src/components/SidebarTabs')
const { SidePanel } = require('../src/renderer/src/components/SidePanel')
if (previousCss) require.extensions['.css'] = previousCss
else delete require.extensions['.css']
if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
else Reflect.deleteProperty(globalThis, 'window')
after(() => {
  if (previousReact) Object.defineProperty(globalThis, 'React', previousReact)
  else Reflect.deleteProperty(globalThis, 'React')
})

const noop = () => undefined
const actions = { open: true, onToggle: noop, onView: noop, onClone: noop }
const explorer = {
  projectId: 'p', name: '프로젝트', path: 'C:/work', activePath: 'src/main.ts',
  gitMarks: new Map([['src/main.ts', ' M'], ['docs/new.md', '??'], ['old.txt', ' D'], ['build', '!!']]),
  onOpenFile: noop, onPickFile: noop, onRename: async (rel: string) => rel,
  onMove: async (rel: string) => rel, onTrash: async () => false, onError: noop
}

test('왼쪽 머리의 책갈피 순서와 Git 배지, 진행 중 팀원 점', () => {
  const tabs = (workerRunning: boolean) => renderToStaticMarkup(createElement(SidebarTabs, {
    active: 'git', onSelect: noop, workerRunning, changes: 3, scheduleRed: workerRunning, scheduleTotal: workerRunning ? 4 : 0
  }))
  const markup = tabs(true)
  assert.deepEqual([...markup.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map(match => match[1]), ['파일', '검색', 'Git', '대화', '일정', '애드온'])
  assert.match(markup, /aria-label="Git"[^>]*aria-selected="true"/)
  assert.match(markup, /title="검색 \(Ctrl\+Shift\+F\)"/)
  assert.match(markup, /class="sidebar-git-badge"[^>]*>3</)
  assert.match(markup, /aria-description="일정 4건"[^>]*>.*?data-red="true" class="sidebar-schedule-badge"[^>]*>4</)
  assert.match(markup, /aria-description="대화 · 진행 중인 팀원 있음"[^>]*>.*?class="sidebar-worker-dot"/)
  assert.doesNotMatch(tabs(false), /sidebar-worker-dot|sidebar-schedule-badge/)
})

test('탐색기 도구와 사이드바 접기·열기 버튼을 표시한다', () => {
  const markup = renderToStaticMarkup(createElement(SidePanel, { ...actions, view: 'explorer', explorer }))
  assert.match(markup, /role="tabpanel" aria-labelledby="sidebar-tab-explorer"/)
  for (const label of ['새 파일', '새 폴더', '새로 고침', '모두 접기']) assert.ok(markup.includes(`aria-label="${label}"`))
  assert.match(markup, /title="사이드바 접기 \(Ctrl\+B\)"/)
  assert.doesNotMatch(markup, /열린 편집기/)
  const collapsed = renderToStaticMarkup(createElement(SidePanel, { ...actions, open: false, view: 'explorer', explorer }))
  assert.match(collapsed, /<aside[^>]*hidden=""/)
  const reveal = renderToStaticMarkup(createElement(SidebarToggle, { open: false, onToggle: noop }))
  assert.match(reveal, /title="사이드바 열기 \(Ctrl\+B\)"/)
})

test('대화 탭은 전달된 목록을 표시하고 Git 탭은 저장소 상태를 표시한다', () => {
  const panel = { ...actions, conversations: '현재 프로젝트의 대화' }
  const conversations = renderToStaticMarkup(createElement(SidePanel, { ...panel, view: 'conversations' }))
  assert.match(conversations, /aria-labelledby="sidebar-tab-conversations".*현재 프로젝트의 대화/)
  const renderGit = (project?: typeof explorer) => renderToStaticMarkup(createElement(SidePanel, { ...panel, view: 'git', explorer: project }))
  const loading = renderGit(explorer)
  assert.match(loading, /aria-labelledby="sidebar-tab-git".*소스 제어.*Git 저장소 찾는 중/)
  assert.match(loading, /class="sidebar-git-badge"[^>]*>3/)
  assert.doesNotMatch(loading, /Git 저장소 복제|현재 프로젝트의 대화/)
  assert.match(renderGit(), /Git 저장소 복제/)
})

test('저장된 탭 제목 중 한울이 붙인 글자는 지금 언어로 보인다', () => {
  const { tabTitle } = require('../src/renderer/src/workspace/tabTitle')
  const tab = (value: object) => ({ id: 'tab', pinned: true, preview: false, ...value })
  assert.equal(tabTitle(tab({ kind: 'browser', key: 'new:1', title: 'New tab', state: { url: '' } })), '새 탭')
  assert.equal(tabTitle(tab({ kind: 'browser', key: 'https://example.com', title: 'Example' })), 'Example')
  assert.equal(tabTitle(tab({ kind: 'diff', key: 'src/a.ts (작업 트리)', title: 'a.ts · Staged ↔ Working file', state: { repo: '.', path: 'src/a.ts', staged: false } })), 'a.ts · 스테이징본 ↔ 작업 파일')
})
