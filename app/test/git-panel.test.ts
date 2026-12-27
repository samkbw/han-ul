import './helpers/i18n'
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { GitStatusResult } from '../src/shared/ipc-types'

const previousCss = require.extensions['.css']
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
const previousReact = Object.getOwnPropertyDescriptor(globalThis, 'React')
require.extensions['.css'] = () => undefined
Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: {} } })
Object.defineProperty(globalThis, 'React', { configurable: true, value: React })
const { GitRepositoryView, repositoryLabels } = require('../src/renderer/src/components/GitPanel')
after(() => {
  if (previousCss) require.extensions['.css'] = previousCss
  else delete require.extensions['.css']
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
  else Reflect.deleteProperty(globalThis, 'window')
  if (previousReact) Object.defineProperty(globalThis, 'React', previousReact)
  else Reflect.deleteProperty(globalThis, 'React')
})

const noop = () => undefined
test('저장소 폴더 이름과 이름이 같은 경우 VS Code의 상위 폴더 설명을 표시한다', () => {
  assert.deepEqual(repositoryLabels('C:\\Users\\user\\ai-ai', ['.', 'nested']), ['ai-ai', 'nested'])
  assert.deepEqual(repositoryLabels('C:\\Users\\user\\ai-ai', ['.', 'ai-ai']), ['ai-ai (C:\\…\\user)', 'ai-ai (.\\)'])
  assert.deepEqual(repositoryLabels('/home/user/ai-ai', ['.', 'ai-ai']), ['ai-ai (/…/user)', 'ai-ai (./)'])
})

const view = (status: GitStatusResult, message = '', busy = false) => renderToStaticMarkup(React.createElement(GitRepositoryView, {
  status, message, busy, onMessage: noop, onRefresh: noop, onOperate: noop, onOpenFile: noop, onOpenDiff: noop
}))

test('브랜치와 원격 차이, 두 변경 구획과 파일 도구를 표시한다', () => {
  const markup = view({
    branch: { name: 'main', upstream: 'origin/main', ahead: 2, behind: 1 },
    marks: [['src/file.txt', 'MM'], ['docs/file.txt', '??'], ['old.txt', ' D'], ['ignored', '!!']]
  })
  assert.match(markup, /title="main">main<.*↑2 ↓1/)
  assert.match(markup, /스테이징된 변경 사항 <span class="git-count">1<.*변경 사항 <span class="git-count">3</)
  for (const label of ['모두 스테이징 해제', '모두 스테이징', '모두 되돌리기', 'file.txt 파일 열기']) {
    assert.ok(markup.includes(`aria-label="${label}"`))
  }
  assert.match(markup, /class="git-path">src<.*class="git-path">docs</)
  assert.match(markup, /aria-label="old.txt · 삭제 · 변경 내용 열기">/)
  assert.match(markup, /aria-label="old.txt 파일 열기"[^>]*disabled/)
  assert.doesNotMatch(markup, /ignored/)
})

test('빈 메시지와 진행 중 중복 실행을 막는다', () => {
  const status: GitStatusResult = { branch: { name: 'main', unborn: true }, marks: [['file.txt', '??']] }
  assert.match(view(status, '  '), /git-primary" disabled="">커밋/)
  assert.match(view(status, 'message'), /git-primary">커밋/)
  assert.match(view(status, 'message'), /모든 변경 사항을 스테이징할지 확인/)
  const busy = view(status, 'message', true)
  for (const label of ['새로 고침', '모두 스테이징', '모두 되돌리기', 'file.txt 파일 열기']) {
    assert.match(busy, new RegExp(`aria-label="${label}"[^>]*disabled`))
  }
  assert.match(busy, /git-primary" disabled="">커밋/)
  assert.match(view({ branch: { detached: true }, marks: [] }), /HEAD \(분리됨\).*변경된 파일이 없습니다/)
})
