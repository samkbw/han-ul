import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { assignKey, cleanKeys, conflictsOf, findShortcut, keyLabel, keyProblem, SHORTCUT_IDS, SHORTCUTS, startsChord, strokeOf } from '../src/shared/shortcuts'
import { copyEntry, trashEntry } from '../src/main/projects/operations'

test('커서가 있는 곳에 따라 단축키를 고른다', () => {
  const places = ['app', 'terminal', 'editor', 'web'] as const
  const at = (stroke: string, keys = {}) => places.map(place => findShortcut(stroke, keys, place))
  assert.deepEqual(at('Ctrl+KeyR'), ['openRecent', undefined, 'openRecent', undefined])
  assert.deepEqual(at('Ctrl+KeyP'), ['findFile', undefined, 'findFile', 'findFile'])
  assert.deepEqual(at('Ctrl+KeyW'), Array(4).fill('closeTab'))
  assert.deepEqual(at('Escape'), ['stopAi', undefined, undefined, undefined])
  for (const code of ['KeyC', 'KeyV', 'KeyX']) assert.deepEqual(at(`Ctrl+${code}`), Array(4).fill(undefined))
  // 사용자가 고른 키는 어디서든 한울이 받는다
  assert.deepEqual(at('F8', { openRecent: 'F8' }), Array(4).fill('openRecent'))
  assert.deepEqual(at('Ctrl+KeyR', { openRecent: 'F8' }), Array(4).fill(undefined))
  assert.equal(strokeOf({ code: 'KeyN', ctrl: true, shift: true, alt: false, meta: false }), 'Ctrl+Shift+KeyN')
  assert.equal(strokeOf({ code: 'KeyN', ctrl: true, shift: false, alt: false, meta: true }), undefined)
})

test('이어 누르는 단축키', () => {
  assert.equal(findShortcut('Ctrl+KeyO', {}, 'app', 'Ctrl+KeyK'), 'openFolder')
  assert.equal(findShortcut('Ctrl+KeyO', {}), 'openFile')
  assert.equal(startsChord('Ctrl+KeyK', {}), true)
  assert.equal(startsChord('Ctrl+KeyK', { openFolder: null }), false)
  assert.equal(keyLabel('Ctrl+KeyK Ctrl+KeyO'), 'Ctrl+K Ctrl+O')
  assert.equal(keyLabel('Ctrl+Backquote'), 'Ctrl+`')
})

test('단축키 바꾸기: 겹치면 다른 쪽 키를 없애고, 되돌리면 기본값이 된다', () => {
  assert.deepEqual(conflictsOf('save', 'Ctrl+KeyO', {}), ['openFile'])
  assert.deepEqual(conflictsOf('save', 'Ctrl+KeyK', {}), ['openFolder'])
  assert.deepEqual(assignKey('save', 'Ctrl+KeyO', {}), { save: 'Ctrl+KeyO', openFile: null })
  assert.deepEqual(assignKey('openFile', undefined, { save: 'Ctrl+KeyO', openFile: null }), { save: null })
  assert.deepEqual(assignKey('save', null, {}), { save: null })
  for (const bad of ['KeyA', 'Ctrl+KeyC', 'F2', 'Shift+KeyA', 'Ctrl+Enter', 'Escape', 'Ctrl+KeyK KeyA']) assert.ok(keyProblem(bad), bad)
  for (const good of ['F8', 'Alt+KeyA', 'Ctrl+Alt+Shift+Digit1', 'Ctrl+KeyK Ctrl+KeyB']) assert.equal(keyProblem(good), undefined, good)
  assert.deepEqual(cleanKeys({ save: 'KeyA', nope: 'F8', git: 'F8', sidebar: 'Ctrl+KeyB' }), { git: 'F8' })
  assert.deepEqual(cleanKeys('x'), {})
  const all = SHORTCUT_IDS.flatMap(id => conflictsOf(id, SHORTCUTS[id].key, {}))
  assert.deepEqual(all, [], '기본 키끼리는 겹치지 않는다')
})

test('복사는 이름을 겹치지 않게 하고, 여러 개는 한 번만 확인하고 지운다', async () => {
  const root = path.resolve(__dirname, '..', '.tmp-test', 'shortcuts')
  await rm(root, { recursive: true, force: true })
  mkdirSync(path.join(root, 'dir'), { recursive: true })
  writeFileSync(path.join(root, 'a.txt'), 'x')
  writeFileSync(path.join(root, 'dir', 'b.txt'), 'y')
  assert.equal(await copyEntry(root, 'a.txt', 'dir'), 'dir/a.txt')
  assert.equal(await copyEntry(root, 'a.txt', ''), 'a copy.txt')
  assert.equal(await copyEntry(root, 'a.txt', ''), 'a copy 2.txt')
  assert.equal(await copyEntry(root, 'dir', ''), 'dir copy')
  assert.equal(readFileSync(path.join(root, 'dir copy', 'b.txt'), 'utf8'), 'y')
  await assert.rejects(copyEntry(root, 'dir', 'dir'))
  await assert.rejects(copyEntry(root, '../x', ''))
  let asked = 0
  const gone: string[] = []
  assert.equal(await trashEntry(root, ['a.txt', 'dir'], async () => { asked++; return true }, async file => { gone.push(path.basename(file)) }), true)
  assert.deepEqual([asked, gone], [1, ['a.txt', 'dir']])
  await assert.rejects(trashEntry(root, ['a.txt', ''], async () => true, async () => { throw new Error('지우면 안 됨') }), /루트/)
  assert.ok(existsSync(path.join(root, 'a.txt')))
  await rm(root, { recursive: true, force: true })
})
