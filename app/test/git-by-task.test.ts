import './helpers/i18n'
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const previousCss = require.extensions['.css']
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
require.extensions['.css'] = () => undefined
Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: {} } })
Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
const { GitFollowGroups } = require('../src/renderer/src/components/GitPanel')
after(() => {
  if (previousCss) require.extensions['.css'] = previousCss; else delete require.extensions['.css']
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window')
})

test('AI 작업 목록은 리드와 팀원 묶음을 최신순으로 표시하며 중복 파일을 유지한다', () => {
  const follow = {
    groups: [
      { id: '3', title: '리드 작업 · 15:30:00 (#3)', team: false, files: [
        { path: 'staged.md', kind: 'change', count: 1 },
        { path: 'gone.md', kind: 'unlink', count: 1 }
      ] },
      { id: '2', title: '검색 수정', team: true, files: [{ path: 'src/search.ts', kind: 'add', count: 1 }] },
      { id: '1', title: '리드 작업 · 15:00:00 (#1)', team: false, files: [{ path: 'staged.md', kind: 'change', count: 1 }] }
    ],
    turnCounts: new Map([['staged.md', [4, 2]]]),
    pickTurn: () => {}
  }
  const html = renderToStaticMarkup(React.createElement(GitFollowGroups, { follow }))
  assert.match(html, /data-follow-group="3" aria-label="리드 작업 · 15:30:00 \(#3\)"[\s\S]*staged\.md.*추가 4줄, 삭제 2줄/)
  assert.match(html, /gone\.md · 삭제/)
  assert.deepEqual([...html.matchAll(/data-follow-group="(\d+)"/g)].map(match => match[1]), ['3', '2', '1'])
  assert.match(html, /data-follow-group="2" aria-label="검색 수정"[\s\S]*src\/search\.ts · 추가/)
  assert.match(html, /data-follow-group="1" aria-label="리드 작업 · 15:00:00 \(#1\)"[\s\S]*staged\.md · 수정/)
  assert.equal([...html.matchAll(/추가 4줄, 삭제 2줄/g)].length, 1)
  assert.doesNotMatch(html, /되돌리기|git-turn-badge/)
})
