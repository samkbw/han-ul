import './helpers/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyPaths, pathsFromArgv, queueOpenPath, takeOpenPaths } from '../src/main/openPaths'

test('실행 인자에서 옵션을 빼고 경로만 절대 경로로 고른다', () => {
  const cwd = join(tmpdir(), 'work')
  assert.deepEqual(pathsFromArgv(['--updated', 'a.md', '--hanul-login', join(cwd, 'b')], cwd), [join(cwd, 'a.md'), join(cwd, 'b')])
  assert.deepEqual(pathsFromArgv([], cwd), [])
})

test('파일·폴더·없는 경로를 나눈다', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hanul-open-'))
  try {
    await mkdir(join(root, 'dir'))
    await writeFile(join(root, 'a.txt'), 'x')
    const r = classifyPaths([join(root, 'a.txt'), join(root, 'dir'), join(root, 'none')])
    assert.equal(r.files.length, 1)
    assert.deepEqual(r.folders.map(f => f.name), ['dir'])
    assert.equal(r.missing.length, 1)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('창마다 받은 요청은 한 번만 가져간다', () => {
  queueOpenPath(7, { kind: 'file', path: 'C:/a.md' })
  queueOpenPath(7, { kind: 'file', path: 'C:/b.md' })
  assert.deepEqual(takeOpenPaths(7).map(r => r.kind === 'file' && r.path), ['C:/a.md', 'C:/b.md'])
  assert.deepEqual(takeOpenPaths(7), [])
})

test('설치 파일: 연결 프로그램 목록·우클릭 메뉴를 넣고, 기본 프로그램은 건드리지 않으며 제거 때 지운다', async () => {
  const nsh = await readFile(new URL('../build/installer.nsh', import.meta.url), 'utf8')
  const rows = [...nsh.matchAll(/!insertmacro \$\{ACTION\} (\w+) "([^"]+)"/g)]
  const types = new Map(rows.map(([, ext, name]) => [ext, name]))
  assert.equal(rows.length, 66)
  assert.equal(types.size, 66)
  assert.equal(types.get('json'), 'JSON')
  assert.equal(types.get('md'), 'Markdown')
  assert.equal(types.get('py'), 'Python')
  assert.equal(types.get('txt'), '$(hanulTypeText)')
  assert.ok(nsh.includes('hanulTypeSuffix ${LANG_ENGLISH} "File"'))
  assert.ok(nsh.includes('hanulTypeSuffix ${LANG_KOREAN} "파일"'))
  assert.ok(nsh.includes('!insertmacro hanulFileTypes hanulOpenWithAdd'))
  assert.ok(nsh.includes('Han-ul.${EXT}" "" "${TYPE} $(hanulTypeSuffix)"'))
  assert.ok(nsh.includes('!insertmacro hanulWriteOpenCommand "Han-ul.${EXT}"'))
  assert.doesNotMatch(nsh, /WriteRegStr .*Software\\Classes\\\.[^\\"]*" ""|UserChoice/)
  for (const key of ['*', 'Directory', 'Directory\\Background']) assert.ok(nsh.includes(`DeleteRegKey SHCTX "Software\\Classes\\${key}\\shell\\Han-ul"`), key)
  assert.match(nsh, /"한울로 열기"/)
  assert.match(nsh, /!macro customUnInstall[\s\S]*\$\{IfNot\} \$\{isUpdated\}[\s\S]*hanulUnregisterOpenWith/)
  assert.match(nsh, /!macro customInstall\r?\n[\s\S]*?uninstall registration complete[^\n]*\n  !insertmacro hanulRegisterOpenWith/)
})

test('편집기 준비 전 여러 파일 열기 요청을 덮어쓰지 않고 순서대로 모두 연다', async () => {
  const source = await readFile('src/renderer/src/workspace/useFileWorkspace.ts', 'utf8')
  assert.match(source, /if \(ready !== pid\) \{ pendingOpen\.current\.push\(/)
  assert.match(source, /for \(const item of pending\) \{[\s\S]*?await open\(item\.pid, item\.path/)
})
