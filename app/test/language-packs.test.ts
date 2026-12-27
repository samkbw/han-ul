import './helpers/i18n'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { initI18n } from '../src/shared/i18n'
import { resources } from '../src/shared/i18n/resources'
import { createLanguagePacks } from '../src/main/languagePacks'
import { listPacks, readPack, savePack } from '../src/main/languagePacks/storage'
import { packTemplate } from '../src/main/languagePacks/template'
import { MAX_PACK_BYTES, checkPack, packCode } from '../src/main/languagePacks/validate'
import { openDb } from '../src/main/store/db'
import { getDisplayLanguage, setDisplayLanguage } from '../src/main/store/settings'

const root = mkdtempSync(join(tmpdir(), 'hanul-packs-'))
after(() => rmSync(root, { recursive: true, force: true }))
const bytes = (value: unknown) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value))
const pack = (messages: unknown = {}, extra: object = {}) => bytes({ code: 'fr', name: 'Français', messages, ...extra })
const rejected = (data: Uint8Array, text: RegExp) => {
  const { problems } = checkPack(data)
  assert.equal(problems.length, 1, problems.join('\n'))
  assert.match(problems[0], text)
}

test('the sample holds all English text and becomes valid once code and name are filled in', () => {
  const sample = JSON.parse(packTemplate())
  assert.equal(Object.keys(sample)[0], 'instructions')
  assert.deepEqual(sample.messages, resources.en)
  assert.equal(checkPack(bytes(sample)).problems.length, 2)
  for (const code of ['fr', 'ja', 'ru', 'pt-BR']) {
    const result = checkPack(bytes({ ...sample, code, name: 'Test' }))
    assert.deepEqual(result.problems, [], code)
    assert.deepEqual(result.pack?.messages, resources.en)
  }
})

test('unusable files are rejected with the reason', () => {
  rejected(bytes('{ not json'), /JSON/)
  rejected(bytes('[]'), /JSON/)
  rejected(new Uint8Array([0xff, 0xfe, 0x7b, 0]), /UTF-8/)
  rejected(new Uint8Array(MAX_PACK_BYTES + 1), /2MB/)
  rejected(bytes({ code: 'fr', name: 'F' }), /messages/)
  rejected(pack({ nope: {} }), /모르는 묶음: nope/)
  rejected(pack({ common: { nope: 'x' } }), /모르는 문구: common:nope/)
  rejected(pack({ common: { __proto__x: 'x' } }), /모르는 문구/)
  rejected(bytes('{"code":"fr","name":"F","messages":{"__proto__":{"a":"b"}}}'), /모르는 묶음/)
  rejected(pack({ common: { save: 1 } }), /글자가 아닌 값: common:save/)
  rejected(pack({ common: [] }), /묶음이 아님/)
  rejected(pack({}, { script: 'x' }), /모르는 항목: script/)
  rejected(pack({}, { name: 'a\u202eb' }), /name/)
})

test('placeholders and tags must match the English text', () => {
  assert.deepEqual(checkPack(pack({ common: { menuFor: 'Menu de {{ name }}' } })).problems, [])
  for (const text of ['Menu', 'Menu {{title}}', '{{name}} {{other}}', '{{name}} {{', '{{name}} $t(common:save)', '{{- name}}']) rejected(pack({ common: { menuFor: text } }), /자리표시자/)
  rejected(pack({ common: { save: '<b>x</b>' } }), /태그/)
  rejected(pack({ settings: { cliMissing: 'x </guide>y<guide>' } }), /태그/)
  assert.deepEqual(checkPack(pack({ settings: { cliMissing: '<guide>Ouvrir</guide> le guide' } })).problems, [])
})

test('plural forms follow the language of the pack', () => {
  const forms = (code: string, ...suffixes: string[]) => checkPack(bytes({ code, name: 'x', messages: { common: Object.fromEntries(suffixes.map(s => [`unread_${s}`, '{{count}}'])) } })).problems.length
  assert.equal(forms('ru', 'one', 'few', 'many', 'other'), 0)
  assert.equal(forms('ar', 'zero', 'one', 'two', 'few', 'many', 'other'), 0)
  assert.equal(forms('ja', 'few'), 1)
  assert.equal(forms('ru', 'two'), 1)
})

test('codes are canonical, cannot leave the folder and cannot replace built-in languages', () => {
  assert.equal(packCode('PT-br'), 'pt-BR')
  for (const code of ['../evil', '..\\evil', 'C:\\x', 'fr/../../x', 'fr.json', '', 'x', 'cimode', 'fr_FR', 5, null, 'fr\n', 'a'.repeat(500)]) {
    if (code === 'fr\n') continue
    assert.equal(packCode(code), undefined, String(code))
    rejected(pack({}, { code }), /code/)
  }
  for (const code of ['en', 'ko', 'KO']) rejected(pack({}, { code }), /기본 제공/)
  for (const code of ['../evil', 'en', 'ko', 'FR']) assert.throws(() => savePack(join(root, 'none'), { code, name: 'x', messages: {} }))
  assert.equal(existsSync(join(root, 'none')), false)
})

test('a saved pack that no longer matches this version keeps its usable text', () => {
  const dir = join(root, 'old')
  mkdirSync(dir)
  writeFileSync(join(dir, 'pack-fr.json'), JSON.stringify({ code: 'fr', name: 'Français', messages: { common: { save: 'Enregistrer', removedKey: 'x' } } }))
  writeFileSync(join(dir, 'pack-de.json'), 'broken')
  writeFileSync(join(dir, 'pack-es.json'), JSON.stringify({ code: 'it', name: 'x', messages: {} }))
  assert.deepEqual(readPack(dir, 'fr')?.messages, { common: { save: 'Enregistrer' } })
  assert.deepEqual(listPacks(dir).map(item => item.code), ['fr'])
})

test('create, add, replace, choose and remove', async () => {
  const dir = join(root, 'flow'), source = join(root, 'my pack.json'), sample = join(root, 'sample.json')
  const db = openDb(join(root, 'flow.db'))
  let picked: string | null = null, answer = false, asked = 0, changes = 0
  const packs = createLanguagePacks({ db, dir, preferred: () => ['ko-KR'], openFile: async () => picked, saveFile: async () => sample,
    confirm: async () => { asked++; return answer }, changed: () => { changes++ } })
  await initI18n('ko')
  assert.deepEqual(packs.view(), { setting: 'system', restartNeeded: false, languages: [{ code: 'en', name: 'English', builtin: true }, { code: 'ko', name: '한국어', builtin: true }] })
  assert.equal(await packs.createTemplate(), true)
  assert.equal(readFileSync(sample, 'utf8'), packTemplate())
  assert.equal(await packs.add(), null)

  picked = source
  writeFileSync(source, pack({ common: { nope: 'x' } }))
  assert.equal((await packs.add())?.status, 'invalid')
  assert.equal(existsSync(dir), false)
  picked = join(root, 'secret-folder', 'missing.json')
  await assert.rejects(packs.add(), (e: Error) => /ENOENT/.test(e.message) && !e.message.includes('secret-folder'))
  picked = source
  writeFileSync(source, pack({ common: { save: 'Un' } }))
  const added = await packs.add()
  assert.ok(added?.status === 'added' && added.code === 'fr' && !added.view.restartNeeded)
  assert.deepEqual(readdirSync(dir), ['pack-fr.json'])

  writeFileSync(source, pack({ common: { save: 'Deux' } }))
  assert.equal(await packs.add(), null)
  assert.equal(readPack(dir, 'fr')?.messages.common.save, 'Un')
  answer = true
  assert.equal((await packs.add())?.status, 'added')
  assert.equal(readPack(dir, 'fr')?.messages.common.save, 'Deux')
  assert.equal(asked, 2)

  assert.throws(() => packs.setLanguage('de'))
  assert.throws(() => packs.setLanguage('../x'))
  assert.equal(getDisplayLanguage(db), 'system')
  const chosen = packs.setLanguage('fr')
  assert.deepEqual([chosen.setting, chosen.restartNeeded], ['fr', true])
  assert.throws(() => packs.remove('en'))
  assert.throws(() => packs.remove('../flow'))
  const removed = packs.remove('fr')
  assert.deepEqual([removed.setting, removed.restartNeeded, getDisplayLanguage(db)], ['system', false, 'system'])
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(changes, 4)
  setDisplayLanguage(db, 'fr')
  assert.equal(packs.view().setting, 'en')
  db.close()
})
