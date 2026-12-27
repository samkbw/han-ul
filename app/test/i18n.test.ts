import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
const { ScheduleNoticeLine } = require('../src/renderer/src/schedule/ScheduleNoticeLine')
import { FAVORITE_FORMS, FAVORITE_REQUEST } from '../src/shared/favorites'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'
import { initI18n, t } from '../src/shared/i18n'
import { compareText, formatDate, formatNumber } from '../src/shared/i18n/format'
import { resolveLanguage } from '../src/shared/i18n/language'
import { resources, type Messages } from '../src/shared/i18n/resources'

const plural = /_(zero|one|two|few|many|other)$/

function values(text: string): string[] {
  return [...new Set([...text.matchAll(/{{\s*([^,}]+)(?:,[^}]*)?}}/g)].map(match => match[1].trim()))].sort()
}

function checkMessages(language: string, messages: Messages, english: Messages = resources.en): void {
  const categories = new Intl.PluralRules(language).resolvedOptions().pluralCategories
  assert.deepEqual(Object.keys(messages).sort(), Object.keys(english).sort(), language)
  for (const [group, entries] of Object.entries(messages)) {
    const expected = new Map<string, string[]>()
    const forms = new Map<string, Set<string>>()
    for (const [key, text] of Object.entries(english[group])) {
      const base = key.replace(plural, '')
      expected.set(base, values(text))
      if (plural.test(key)) forms.set(base, new Set(categories))
    }
    const actual = new Set<string>()
    for (const [key, text] of Object.entries(entries)) {
      const label = `${language}/${group}:${key}`
      assert.ok(typeof text === 'string' && text.trim(), label)
      const base = key.replace(plural, '')
      const suffix = key.match(plural)?.[1]
      const required = forms.get(base)
      if (required) {
        assert.ok(suffix && (categories.includes(suffix as Intl.LDMLPluralRule) || suffix === 'zero'), label)
        required.delete(suffix)
      } else assert.equal(suffix, undefined, label)
      assert.deepEqual(values(text), expected.get(base), label)
      actual.add(base)
    }
    assert.deepEqual([...actual].sort(), [...expected.keys()].sort(), group)
    for (const [base, required] of forms) assert.equal(required.size, 0, `${language}/${group}:${base}`)
  }
}

test('all locale files are registered and match the English keys and placeholders', () => {
  const directory = new URL('../src/shared/i18n/locales/', import.meta.url)
  assert.deepEqual(readdirSync(directory).sort(), Object.keys(resources).sort())
  for (const [language, messages] of Object.entries(resources)) {
    const files = readdirSync(new URL(language, directory)).sort()
    assert.deepEqual(files, Object.keys(messages).map(key => key + '.json').sort())
    checkMessages(language, messages)
  }
  const declaration = readFileSync(new URL('../src/shared/i18n/messages.d.ts', import.meta.url), 'utf8')
  const types = declaration.match(/resources: ({[\s\S]*?\n    })/)
  assert.ok(types)
  assert.deepEqual(JSON.parse(types[1]), resources.en)
})

test('plural categories vary by locale but placeholders and nonempty text are required', () => {
  const english = { common: { item_one: '{{count}} item', item_other: '{{count}} items' } }
  const korean = { common: { item_other: '{{count}}개' } }
  checkMessages('en', english, english)
  checkMessages('ko', korean, english)
  assert.throws(() => checkMessages('ko', { common: {} }, english))
  assert.throws(() => checkMessages('ko', { common: { item_other: ' ' } }, english))
  assert.throws(() => checkMessages('ko', { common: { item_other: '{{total}}개' } }, english))
  assert.throws(() => checkMessages('en', korean, english))
})

test('system uses only the first language and explicit codes must be registered', () => {
  assert.equal(resolveLanguage('system', ['ko-KR']), 'ko')
  assert.equal(resolveLanguage('system', ['KO']), 'ko')
  assert.equal(resolveLanguage('system', ['en-US', 'ko']), 'en')
  assert.equal(resolveLanguage('system', []), 'en')
  assert.equal(resolveLanguage('system', ['kok']), 'en')
  assert.equal(resolveLanguage('ko', ['en']), 'ko')
  assert.equal(resolveLanguage('en', ['ko']), 'en')
  assert.equal(resolveLanguage('unknown', ['ko']), 'en')
  assert.equal(resolveLanguage('__proto__', []), 'en')
  assert.equal(resolveLanguage('fr', [], { fr: {} }), 'fr')
})

test('English schedule alerts render with localized actions and dates', async () => {
  await initI18n('en')
  const item = { id: 'review', title: 'Review', date: '2026-12-13', time: null, reminders: [], repeat: 'once' as const, weekdays: [], completed: false }
  const html = renderToStaticMarkup(createElement(ScheduleNoticeLine, {
    notice: { kind: 'check', key: 'check', items: [item] }, count: 2, busy: false,
    onMark: () => {}, onDismiss: () => {}, onPrepare: () => null, onNext: () => {}
  }))
  assert.match(html, /Did you finish “Review” on 12\/13\/2026\? · 1 more/)
  assert.match(html, />Done<.*>Not yet<.*>Next alert</)
  assert.equal(FAVORITE_FORMS.file.label, 'File')
  assert.equal(FAVORITE_REQUEST, 'Save the last result as a favorite.')
  await initI18n('ko')
  assert.equal(FAVORITE_FORMS.file.label, '파일')
  assert.equal(FAVORITE_REQUEST, '방금 결과를 즐겨찾기로 정리해 줘')
})

test('extra packs fall back to English and formatting follows the active language', async () => {
  await initI18n('en', { en: { update: { preparing: 'Custom' } } })
  assert.equal(t('update:preparing'), 'Custom')
  assert.equal(resources.en.update.preparing === 'Custom', false)
  await initI18n('fr', { fr: { update: { starting: 'Démarrage…' } } })
  assert.equal(t('update:starting'), 'Démarrage…')
  assert.equal(t('update:preparing'), resources.en.update.preparing)
  assert.equal(formatNumber(1234.5), new Intl.NumberFormat('fr').format(1234.5))
  assert.equal(formatDate(0), new Intl.DateTimeFormat('fr').format(0))
  assert.equal(compareText('é', 'e'), 'é'.localeCompare('e', 'fr'))
  await initI18n('not-registered')
  assert.equal(t('update:starting'), resources.en.update.starting)
})
