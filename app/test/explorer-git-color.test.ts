import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { changedDirs, gitChanges, gitKind, gitKindOf } from '../src/renderer/src/gitColor'

test('Git 상태 두 글자를 색 종류로 나눈다', () => {
  for (const [status, kind] of [[' M', 'modified'], ['MM', 'modified'], ['R ', 'modified'], ['UU', 'modified'], ['AA', 'modified'],
    ['??', 'added'], ['A ', 'added'], ['AM', 'added'], [' D', 'deleted'], ['D ', 'deleted'], ['AD', 'deleted'], ['!!', 'ignored']] as const)
    assert.equal(gitKind(status), kind, status)
  assert.equal(gitKind(undefined), undefined)
})

test('무시된 폴더 안은 무시됨, 바뀐 파일의 상위 폴더에 점, 소스 제어 목록에선 무시됨 제외', () => {
  const marks = new Map([['src/a/b.ts', ' M'], ['docs/new.md', '??'], ['build', '!!'], ['x.log', '!!']])
  assert.equal(gitKindOf(marks, 'build/out/c.js'), 'ignored')
  assert.equal(gitKindOf(marks, 'src/a/b.ts'), 'modified')
  assert.equal(gitKindOf(marks, 'src/a'), undefined)
  assert.deepEqual([...changedDirs(marks)].sort(), ['docs', 'src', 'src/a'])
  assert.deepEqual(gitChanges(marks).map(([p]) => p), ['src/a/b.ts', 'docs/new.md'])
})

test('탐색기와 파일 탭이 같은 Git 색 클래스를 쓴다', () => {
  const dir = join(process.cwd(), 'src/renderer/src')
  const explorer = readFileSync(join(dir, 'components/Explorer.tsx'), 'utf8')
  assert.equal((explorer.match(/advanced-explorer-row\$\{gitClass\(/g) ?? []).length, 1)
  assert.match(explorer, /advanced-explorer-dot/)
  assert.match(readFileSync(join(dir, 'workspace/Workspace.tsx'), 'utf8'), /git-name git-\$\{kind\}/)
  const css = readFileSync(join(dir, 'components/explorer.css'), 'utf8')
  for (const kind of ['modified', 'added', 'deleted', 'ignored']) assert.ok(css.includes(`var(--git-${kind})`), kind)
  assert.match(css, /\.git-deleted[^{]*\{ text-decoration: line-through; \}/)
})

test('Git 메뉴: 스테이징된 변경·변경으로 나누고, 양쪽 다 바뀌면 둘 다, 무시됨 제외', async () => {
  const { gitSections, duplicateNames } = await import('../src/renderer/src/gitColor')
  const marks = new Map([['a/x.ts', 'MM'], ['b/x.ts', 'A '], ['.gitignore', ' M'], ['n.md', '??'], ['d.txt', ' D'], ['c.ts', 'UU'], ['out', '!!']])
  const { staged, changes } = gitSections(marks)
  assert.deepEqual(staged.map(e => [e.path, e.letter, e.kind]), [['a/x.ts', 'M', 'modified'], ['b/x.ts', 'A', 'added']])
  assert.deepEqual(changes.map(e => [e.path, e.letter, e.kind]),
    [['a/x.ts', 'M', 'modified'], ['.gitignore', 'M', 'modified'], ['n.md', 'U', 'added'], ['d.txt', 'D', 'deleted'], ['c.ts', '!', 'modified']])
  assert.deepEqual([...duplicateNames(staged)], ['x.ts'])
  assert.deepEqual([...duplicateNames(changes)], [])
})
