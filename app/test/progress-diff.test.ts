import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ActivityDiff } from '../src/shared/ipc-types'

const dir = join(__dirname, '../src/renderer/src')
// .tsx는 node 쪽 tsconfig에서 jsx가 꺼져 있어 경로를 변수로 넘겨 불러온다.
type DiffFile = { path: string; lines: { kind: string; text: string }[] }
const modulePath = '../src/renderer/src/components/ProgressCards.tsx'
const parseDiffs = async (diffs: Record<string, string> | undefined): Promise<DiffFile[]> => (await import(modulePath)).parseDiffs(diffs)

test('Claude Edit/Write 형식을 파일별 추가·삭제 줄로 나눈다', async () => {
  const files = await parseDiffs({ a: 'file_path: src/a.ts\nold_string:\nx\nnew_string:\ny', b: 'file_path: b.ts\ncontent:\nhi' })
  assert.deepEqual(files.map(f => f.path), ['src/a.ts', 'b.ts'])
  assert.deepEqual(files[0].lines, [{ kind: 'del', text: '-x' }, { kind: 'add', text: '+y' }])
  assert.deepEqual(files[1].lines, [{ kind: 'add', text: '+hi' }])
})

test('Codex unified diff를 파일별로 나눈다', async () => {
  const files = await parseDiffs({ turn: 'diff --git a/x.ts b/x.ts\nindex 1..2\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/y.ts b/y.ts\n+z' })
  assert.deepEqual(files.map(f => f.path), ['x.ts', 'y.ts'])
  assert.deepEqual(files[0].lines.map(l => l.kind), ['ctx', 'del', 'add'])
  assert.deepEqual(await parseDiffs(undefined), [])
  assert.deepEqual(await parseDiffs({ t: '' }), [])
})

test('공식 항목의 파일명과 추가·삭제·수정 내용을 표시한다', async () => {
  const diffs: ActivityDiff[] = [
    { path: 'C:/src/한 글.ts', text: '--- text\r\n+body\r\n', format: 'added' },
    { path: 'deleted.ts', text: 'old\n', format: 'deleted' },
    { path: 'updated.ts', text: '@@ -1 +1 @@\n--- old\n+++ new', format: 'patch' },
    { path: 'empty.ts', text: '', format: 'added' }
  ]
  const files: DiffFile[] = (await import(modulePath)).activityDiffFiles(diffs)
  assert.deepEqual(files.map(file => file.path), diffs.map(diff => diff.path))
  assert.deepEqual(files.map(file => file.lines.map(line => line.text)),
    [['+--- text', '++body'], ['-old'], ['@@ -1 +1 @@', '--- old', '+++ new'], []])
  assert.deepEqual(files[2].lines.map(line => line.kind), ['ctx', 'del', 'add'])
})

test('지금 쓰는 카드에 연결되고 색은 테마 변수만 쓴다', () => {
  for (const f of ['components/ChatActivity.tsx', 'components/ActiveChatProgress.tsx']) assert.match(readFileSync(join(dir, f), 'utf8'), /<ProgressDiffs /, f)
  assert.match(readFileSync(join(dir, 'components/ClaudeActivity.tsx'), 'utf8'), /activityDiffFiles\(\[diff\]\)/)
  assert.match(readFileSync(join(dir, 'components/CodexActivity.tsx'), 'utf8'), /<ProgressDiffs diffs=\{activity\.diffs\}/)
  const css = readFileSync(join(dir, 'styles.css'), 'utf8')
  for (const sel of ['.diff-add', '.diff-del']) {
    const rule = css.slice(css.indexOf(`${sel} {`), css.indexOf('}', css.indexOf(`${sel} {`)))
    assert.match(rule, /var\(--/, sel)
    assert.doesNotMatch(rule, /#[0-9a-f]{3,6}/i, sel)
  }
  assert.doesNotMatch(readFileSync(join(dir, 'components/ProgressCards.tsx'), 'utf8'), /export function ProgressCards/)
})
