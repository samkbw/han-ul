import './helpers/i18n'
// 경로 보호 시험: 한글 경로(이 프로젝트 폴더 아래)에서 루트 밖으로 나가는 경로를 모두 막는지
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
// rmSync(recursive) 는 Node 24.13 에서 한글 경로일 때 비정상 종료하므로 비동기 rm 을 쓴다
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { listDir, readText, writeText } from '../src/main/projects/files'
import { rankMentionPaths, searchMentions } from '../src/main/projects/mentions'
import { createEntry, renameEntry, trashEntry, validateName } from '../src/main/projects/operations'
import { isLocalOrInProject, PathEscapeError, resolveFile, resolveInside } from '../src/main/projects/paths'

const base = path.resolve(__dirname, '..', '.tmp-test', 'paths')
const root = path.join(base, '한글 프로젝트')
let outside = ''

before(async () => {
  await rm(base, { recursive: true, force: true })
  mkdirSync(path.join(root, '폴더'), { recursive: true })
  mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true })
  writeFileSync(path.join(root, '폴더', '메모.txt'), '안녕하세요\n', 'utf8')
  writeFileSync(path.join(root, 'b.bin'), Buffer.from([1, 2, 0, 3]))
  writeFileSync(path.join(root, 'big.txt'), Buffer.alloc(5 * 1024 * 1024 + 1, 0x61))
  outside = mkdtempSync(path.join(tmpdir(), 'han-ul-out-'))
  writeFileSync(path.join(outside, 'secret.txt'), 'secret', 'utf8')
  // 정션은 관리자 권한 없이 만들 수 있다
  symlinkSync(outside, path.join(root, 'escape'), 'junction')
})

after(async () => {
  await rm(base, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

test('정상 경로는 루트 안의 실제 경로로 바뀐다', () => {
  // Windows 경로는 대소문자를 구분하지 않는다 (실행 위치에 따라 드라이브가 c: 또는 C:)
  const eq = (a: string, b: string): void => assert.equal(a.toLowerCase(), b.toLowerCase())
  eq(resolveInside(root, '폴더/메모.txt'), path.join(root, '폴더', '메모.txt'))
  eq(resolveInside(root, '폴더\\메모.txt'), path.join(root, '폴더', '메모.txt'))
  eq(resolveInside(root, ''), root)
  eq(resolveInside(root, './폴더/새파일.txt'), path.join(root, '폴더', '새파일.txt'))
})

test('루트 밖 경로는 실제 위치를 돌려주고 명시적 허용을 요구한다', () => {
  const bad = [
    '..', '../x', '폴더/../../x', '폴더\\..\\..\\x', 'escape/secret.txt', 'escape', 'escape/new.txt', path.join(outside, 'secret.txt')
  ]
  for (const rel of bad) {
    const result = resolveFile(root, rel)
    assert.equal(result.outside, true)
    assert.ok(path.isAbsolute(result.absolutePath))
    assert.throws(() => resolveInside(root, rel), (e: unknown) => e instanceof PathEscapeError && e.absolutePath === result.absolutePath)
    assert.equal(resolveInside(root, rel, true), result.absolutePath)
  }
  assert.equal(resolveFile(root, 'escape/secret.txt').absolutePath.toLowerCase(), path.join(outside, 'secret.txt').toLowerCase())
  for (const invalid of ['a\0b', 'C:x', '메모.txt:stream']) assert.throws(() => resolveInside(root, invalid), PathEscapeError)
})

test('명시적으로 선택한 프로젝트 밖 파일은 읽고 저장할 수 있다', async () => {
  const target = path.join(outside, 'explicit.txt')
  await assert.rejects(writeText(root, target, 'outside'), PathEscapeError)
  await writeText(root, target, 'outside', true)
  assert.equal((await readText(root, target, true)).text, 'outside')
  await assert.rejects(readText(root, target), PathEscapeError)
})

test('읽기: 글자 파일은 읽고, 바이너리·5MB 초과·폴더는 알기 쉬운 오류', async () => {
  assert.deepEqual(await readText(root, '폴더/메모.txt'), { text: '안녕하세요\n', encoding: 'utf8' })
  await assert.rejects(readText(root, 'b.bin'), /바이너리/)
  await assert.rejects(readText(root, 'big.txt'), /5MB/)
  await assert.rejects(readText(root, '폴더'), /폴더/)
  await assert.rejects(readText(root, 'escape/secret.txt'), PathEscapeError)
})

test('쓰기: 안에는 쓰고 밖(정션)에는 못 쓴다', async () => {
  await writeText(root, '폴더/새 파일.md', '# 제목')
  assert.equal((await readText(root, '폴더/새 파일.md')).text, '# 제목')
  await assert.rejects(writeText(root, 'escape/hack.txt', 'x'), PathEscapeError)
  await assert.rejects(writeText(root, '../hack.txt', 'x'), PathEscapeError)
})

test('나무: 폴더 먼저·이름 순, node_modules 도 보인다', async () => {
  const names = (await listDir(root, '')).map((e) => `${e.isDir ? 'D' : 'F'}:${e.name}`)
  assert.deepEqual(names, ['D:escape', 'D:node_modules', 'D:폴더', 'F:b.bin', 'F:big.txt'])
  const sub = await listDir(root, '폴더')
  assert.equal(sub[0].relPath, '폴더/메모.txt')
  await assert.rejects(listDir(root, '..'), PathEscapeError)
})

test('멘션: 빈 검색과 폴더 접두사는 바로 아래 경로만, 정확한 파일 이름은 유사 결과보다 먼저', () => {
  const paths = ['src/', 'src/nested/', 'test/', 'src/ChatPanel.tsx', 'src/nested/Other.ts', 'test/ChatPanel.tsx', 'README.md']
  assert.deepEqual(rankMentionPaths(paths, '').map(entry => entry.path), ['README.md', 'src/', 'test/'])
  assert.deepEqual(rankMentionPaths(paths, './SRC\\').map(entry => entry.path), ['src/ChatPanel.tsx', 'src/nested/'])
  assert.deepEqual(rankMentionPaths(paths, 'chatpanel').map(entry => entry.path), ['src/ChatPanel.tsx', 'test/ChatPanel.tsx'])
  assert.deepEqual(rankMentionPaths(paths, 'src/cp').map(entry => entry.path), ['src/ChatPanel.tsx'])
  assert.equal(rankMentionPaths(Array.from({ length: 101 }, (_, i) => `file-${i}.txt`), 'file').length, 100)
})

test('멘션: 프로젝트 안 상대 경로를 반환하고 무시한 파일과 외부 정션은 건너뛴다', async () => {
  writeFileSync(path.join(root, '.gitignore'), 'hidden.txt\n')
  writeFileSync(path.join(root, 'hidden.txt'), 'ignored', 'utf8')
  assert.deepEqual(await searchMentions(root, '폴더/메모'), [
    { path: '폴더/메모.txt', name: '메모.txt', type: 'file' },
  ])
  assert.deepEqual(await searchMentions(root, 'escape'), [])
  assert.deepEqual(await searchMentions(root, 'secret'), [])
  assert.deepEqual(await searchMentions(root, 'hidden'), [])
})


test('이름: 금지 문자·예약 이름·빈 이름과 Windows에서 정규화되는 이름 거부', () => {
  for (const name of ['', ' ', '.', '..', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b',
    'CON', 'nul.txt', 'COM1', 'LPT9.log', 'PRN', 'AUX', 'com¹.txt', 'a.', 'a ', 'a\0b']) {
    assert.throws(() => validateName(name), /이름/, name)
  }
  for (const name of ['한글 파일.txt', '.gitignore', 'COM10', 'console.ts']) validateName(name)
})

test('생성·이름 변경: 기존 대상은 보존하고 루트·탈출 경로 거부', async () => {
  const dir = await createEntry(root, '', '작업', true)
  const file = await createEntry(root, dir, 'a.txt', false)
  await writeText(root, file, 'keep')
  await createEntry(root, dir, 'b.txt', false)
  await assert.rejects(createEntry(root, dir, 'a.txt', false), /이미 있습니다/)
  await assert.rejects(createEntry(root, '', '작업', true), /이미 있습니다/)
  await assert.rejects(renameEntry(root, file, 'b.txt'), /이미 있습니다/)
  await assert.rejects(renameEntry(root, file, '../x'), /이름/)
  await assert.rejects(renameEntry(root, '../x', 'x'), PathEscapeError)
  await assert.rejects(renameEntry(root, 'escape/secret.txt', 'x'), PathEscapeError)
  await assert.rejects(renameEntry(root, '', 'x'), /루트/)
  await assert.rejects(createEntry(root, 'escape', 'x', false), PathEscapeError)
  const renamed = await renameEntry(root, file, '새 이름.txt')
  assert.equal(renamed, '작업/새 이름.txt')
  assert.equal((await readText(root, renamed)).text, 'keep')
  assert.equal(await renameEntry(root, renamed, '새 이름.txt'), renamed)
  assert.equal(await renameEntry(root, '작업/b.txt', 'B.txt'), '작업/B.txt')
  assert.equal(await renameEntry(root, dir, '이동'), '이동')
  assert.equal((await readText(root, '이동/새 이름.txt')).text, 'keep')
})

test('휴지통: 취소 시 실행하지 않고 승인 후 경로를 다시 검사한다', async () => {
  let calls = 0
  const trash = async (file: string): Promise<void> => {
    calls++
    assert.equal(file.toLowerCase(), path.join(root, '폴더', '메모.txt').toLowerCase())
  }
  for (const rel of ['', '.', '../x', 'escape', 'escape/secret.txt']) {
    await assert.rejects(trashEntry(root, rel, async () => true, trash))
  }
  assert.equal(await trashEntry(root, '폴더/메모.txt', async () => false, trash), false)
  assert.equal(calls, 0)
  assert.equal(await trashEntry(root, '폴더/메모.txt', async () => true, trash), true)
  assert.equal(calls, 1)
  await createEntry(root, '', '교체', true)
  await assert.rejects(trashEntry(root, '교체', async () => {
    await rm(path.join(root, '교체'), { recursive: true })
    symlinkSync(outside, path.join(root, '교체'), 'junction')
    return true
  }, trash), PathEscapeError)
  assert.equal(calls, 1)
})

test('네트워크 경로는 실제 위치 조회 전에 거절한다', { skip: process.platform !== 'win32' }, () => {
  const network = '\\\\server\\share\\project'
  assert.ok(isLocalOrInProject(network, path.resolve(network, 'file')))
  assert.ok(!isLocalOrInProject(network, path.resolve(network, '../file')))
  for (const file of ['\\\\server\\share\\file', '//server/share/file', '\\\\?\\UNC\\server\\share\\file'])
    assert.throws(() => resolveFile(root, file), /로컬 파일/)
})
