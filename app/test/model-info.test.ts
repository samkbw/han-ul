import './helpers/i18n'
import test from 'node:test'
import assert from 'node:assert/strict'
import { claudeModelInfo, codexModelInfo, unionEfforts } from '../src/main/adapters/modelInfo'
import { modelEfforts, modelOptions, effortOptions } from '../src/renderer/src/uiLogic'

// Shaped like the real initialize `models` (synthetic values, CLI order kept).
const claudeRaw = [
  { value: 'default', resolvedModel: 'x-big-9', displayName: 'Default (recommended)', description: 'Best', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'big', resolvedModel: 'x-big-9', displayName: 'Big', description: 'Large', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'small', resolvedModel: 'x-small-3', displayName: 'Small', description: 'Fast' },
  { value: 'x-big-8', resolvedModel: 'x-big-8', displayName: 'Big 8', overflow: true, supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
  { value: 'x-small-3', resolvedModel: 'x-small-3', displayName: 'Small 3', overflow: true, supportsEffort: false }
]

test('Claude preserves official overflow flags, ordering and per-model efforts', () => {
  const info = claudeModelInfo(claudeRaw)
  assert.deepEqual(info.map(m => m.overflow), [undefined, undefined, undefined, true, true])
  assert.deepEqual(info.find(m => m.value === 'x-big-8')!.efforts, ['low', 'medium', 'high', 'max'])
  assert.deepEqual(info.find(m => m.value === 'x-small-3')!.efforts, [])
  assert.equal(info[0].displayName, 'Default (recommended)')
  assert.equal(info[0].description, 'Best')
  assert.deepEqual(unionEfforts(info), ['default', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(claudeModelInfo(undefined), [])
})

test('only overflow rows fold, and saved model ids select a single official row', () => {
  const info = claudeModelInfo(claudeRaw)
  info.push({ value: 'x-new-1', displayName: 'New 1', resolvedModel: 'x-new-1', efforts: [] })
  const list = { models: ['default', ...info.map(m => m.value).filter(v => v !== 'default')], info }
  const { current, shown, folded } = modelOptions(list, 'x-big-9')
  assert.equal(current?.value, 'big')
  assert.deepEqual(shown.map(m => m.value), ['default', 'big', 'small', 'x-new-1'])
  assert.deepEqual(folded.map(m => m.value), ['x-big-8', 'x-small-3'])
  assert.equal(modelOptions(list, 'default').current?.value, 'default')
  const exact = modelOptions(list, 'x-small-3')
  assert.equal(exact.current?.value, 'x-small-3')
  assert.equal(exact.shown.filter(m => m === exact.current).length, 1)
  assert.deepEqual(exact.folded, [])
  assert.equal(modelOptions(list, 'gone-model').current, undefined)
  assert.deepEqual(modelOptions({ models: ['default', 'a'] }, 'a').shown.map(m => m.displayName), ['기본 모델', 'a'])
})

test('efforts follow the selected model; unsupported effort falls back visibly as its own option', () => {
  const info = claudeModelInfo(claudeRaw)
  const list = { models: info.map(m => m.value), info }
  assert.deepEqual(modelEfforts(list, 'x-big-8'), ['low', 'medium', 'high', 'max'])
  assert.deepEqual(modelEfforts(list, 'x-small-3'), [])
  assert.deepEqual(modelEfforts(list, 'x-big-9'), modelEfforts(list, 'big'))
  assert.equal(modelEfforts(list, 'unknown'), undefined)
  assert.deepEqual(effortOptions(modelEfforts(list, 'x-big-8')!).map(o => o.value), ['default', 'low', 'medium', 'high', 'max'])
})

test('Codex preserves hidden metadata and keeps hidden rows out of the picker', () => {
  const info = codexModelInfo([
    { model: 'c-1', displayName: 'C 1', description: 'd1', isDefault: true, hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'ultra' }] },
    { model: 'c-hidden', hidden: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] },
    { model: 'c-2', displayName: 'C 2', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'medium' }] }
  ])
  assert.deepEqual(info.map(m => m.hidden), [undefined, false, true, false])
  const { shown, folded } = modelOptions({ models: ['default', 'c-1', 'c-2'], info }, 'c-hidden')
  assert.deepEqual(shown.map(m => m.value), ['default', 'c-1', 'c-2'])
  assert.deepEqual(folded, [])
  assert.equal(info[0].displayName, '기본 모델 · C 1')
  assert.deepEqual(info[0].efforts, ['low', 'ultra'])
  assert.deepEqual(info[3].efforts, ['medium'])
})

test('original model settings determine effort validation', async () => {
  const { fixture } = await import('./fakes')
  const f = fixture()
  try {
    const info = claudeModelInfo(claudeRaw)
    Object.assign(f.adapters.claude, { check: async () => ({ installed: true, login: 'ok' as const, models: info.map(m => m.value), modelInfo: info, efforts: unionEfforts(info) }) })
    const service = f.createService()
    await service.refreshStatus('claude')
    assert.equal(service.status().find(s => s.provider === 'claude')!.models!.info!.length, 5)
    const c = service.create(f.project.id, '대화', 'claude', 'big')
    await service.setEffort(c.id, 'xhigh')
    await service.setModel(c.id, 'x-big-8')
    assert.equal(service.effort(c.id), 'xhigh')
    await assert.rejects(service.setEffort(c.id, 'xhigh'))
    await service.setEffort(c.id, 'max')
    await service.setModel(c.id, 'big')
    assert.equal(service.effort(c.id), 'max')
  } finally { await f.cleanup() }
})
