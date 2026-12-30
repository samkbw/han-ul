import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { activeLanguage, i18n, initI18n, t } from '../src/shared/i18n'
import { formatDate, formatNumber } from '../src/shared/i18n/format'
import { selectLanguage } from '../src/main/languagePacks/select'
import { deletePack, savePack } from '../src/main/languagePacks/storage'
import { openDb } from '../src/main/store/db'
import { setDisplayLanguage } from '../src/main/store/settings'
import { LOGIN_FLAG, restartArgs } from '../src/main/window'
const { languageFromAddress } = require('../src/renderer/src/i18n')

const root = mkdtempSync(join(tmpdir(), 'hanul-language-'))
const db = openDb(join(root, 'test.db'))
after(() => { db.close(); rmSync(root, { recursive: true, force: true }) })
const source = (path: string) => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8')

test('the default follows Windows and a saved choice wins', () => {
  assert.equal(selectLanguage(db, root, ['ko-KR']).code, 'ko')
  assert.equal(selectLanguage(db, root, ['en-US', 'ko']).code, 'en')
  assert.equal(selectLanguage(db, root, ['fr-FR']).code, 'en')
  setDisplayLanguage(db, 'en')
  assert.equal(selectLanguage(db, root, ['ko-KR']).code, 'en')
  setDisplayLanguage(db, 'ko')
  assert.equal(selectLanguage(db, root, ['en-US']).code, 'ko')
  setDisplayLanguage(db, 'ru')
  assert.deepEqual(selectLanguage(db, root, ['ko-KR']), { code: 'en', packs: {} })
})

test('an added pack gives the same text in main, app windows and the update window', async () => {
  savePack(root, { code: 'ru', name: 'Русский', messages: {
    common: { save: 'Сохранить', unread_one: '{{count}} новое', unread_few: '{{count}} новых (few)', unread_many: '{{count}} новых (many)' },
    update: { starting: 'Запуск & «Han-ul»…' }
  } })
  setDisplayLanguage(db, 'ru')
  const selected = selectLanguage(db, root, ['ko-KR'])
  await initI18n(selected.code, selected.packs)
  const read = () => [i18n.language, t('common:save'), t('common:cancel'), ...[1, 3, 5].map(count => t('common:unread', { count })), t('update:starting'), formatNumber(1234.5), formatDate(0)]
  const main = read()
  assert.deepEqual(main.slice(0, 7), ['ru', 'Сохранить', 'Cancel', '1 новое', '3 новых (few)', '5 новых (many)', 'Запуск & «Han-ul»…'])

  // IPC copies the value to a window
  const sent = structuredClone(activeLanguage())
  await initI18n('ko')
  assert.equal(t('common:save'), '저장')
  await initI18n(sent.code, sent.packs)
  assert.deepEqual(read(), main)

  const query = new URLSearchParams({ lang: 'ru', update: 'starting', pack: JSON.stringify({ update: sent.packs.ru.update }) })
  const address = languageFromAddress('?' + query)
  await initI18n(address.code, address.packs)
  assert.equal(t('update:starting'), main[6])
  assert.deepEqual(languageFromAddress('?lang=ko&update=starting'), { code: 'ko', packs: {} })
})

test('built-in packs survive startup and window transfer and revert on deletion', async () => {
  for (const code of ['ko', 'en'] as const) {
    savePack(root, { code, name: 'Custom', messages: { common: { save: 'Custom', cancel: '  ' }, update: { starting: 'Starting!' } } })
    setDisplayLanguage(db, 'system')
    const selected = selectLanguage(db, root, [code === 'ko' ? 'ko-KR' : 'en-US'])
    await initI18n(selected.code, selected.packs)
    assert.equal(i18n.language, code)
    assert.equal(t('common:save'), 'Custom')
    assert.equal(t('common:cancel'), code === 'ko' ? '취소' : 'Cancel')
    const sent = structuredClone(activeLanguage())
    const query = new URLSearchParams({ lang: code, pack: JSON.stringify({ update: sent.packs[code].update }) })
    const address = languageFromAddress('?' + query)
    await initI18n(address.code, address.packs)
    assert.equal(t('update:starting'), 'Starting!')
    await initI18n(sent.code, sent.packs)
    assert.equal(t('common:save'), 'Custom')
    deletePack(root, code)
    setDisplayLanguage(db, code)
    const restored = selectLanguage(db, root, [])
    await initI18n(restored.code, restored.packs)
    assert.equal(t('common:save'), code === 'ko' ? '저장' : 'Save')
  }
})

test('every window path uses the active language and nothing pins Korean', () => {
  assert.doesNotMatch(source('main/i18n.ts'), /pinned/)
  assert.match(source('main/ipc.ts'), /handle\(DISPLAY_LANGUAGE_CHANNEL, \(\) => activeLanguage\(\)\)/)
  for (const file of ['index', 'notice']) assert.match(source(`preload/${file}.ts`), /displayLanguage: \(\): Promise<ActiveLanguage>/)
  assert.match(source('main/updateWindows/windows.ts'), /pack: JSON.stringify\(\{ update: pack \}\)/)
})

test('restart uses the normal quit path and drops one-time launch arguments', () => {
  assert.deepEqual(restartArgs(['Han-ul.exe', LOGIN_FLAG, '--updated', '--disable-gpu', 'C:\\a.txt'], true), ['--disable-gpu'])
  assert.deepEqual(restartArgs(['electron.exe', '.', 'C:\\a.txt', '--x'], false), ['.', '--x'])
  assert.match(source('main/index.ts'), /app\.relaunch\(\{ args: restartArgs\(process\.argv, app\.isPackaged\) \}\) \}\s*catch \(error\) \{ resumeEditing\(\); throw error \}\s*app\.quit\(\)/)
})
