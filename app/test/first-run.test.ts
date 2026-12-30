import './helpers/i18n'
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import type { ReactElement } from 'react'

const React = require('react')
Object.assign(globalThis, { React })
const calls: unknown[][] = []
let rows: unknown[] = []
const component = '../src/renderer/src/components/'
function stub(path: string, exports: object) {
  const id = require.resolve(path)
  require.cache[id] = { ...module, id, loaded: true, exports } as NodeModule
}
stub('../src/renderer/src/api', { api: { invoke: async (...args: unknown[]) => { if (args[0] === 'accounts.list') return rows; calls.push(args); return true } }, errText: String })
stub('../src/renderer/src/confirm', {})
for (const name of ['WorkerRules', 'UsageRules', 'RuleChat', 'AccountsSettings']) stub(component + name, { [name]: name, AccountCard: 'AccountCard' })
stub(component + 'rulesSettings.css', {})
stub('../src/renderer/src/workspace/DiffTab', { ComparisonEditor: 'ComparisonEditor' })
const { FirstRun, needsRules } = require(component + 'FirstRun')
const { RulePair } = require(component + 'RulesSettings')

// 렌더링마다 훅 상태를 이어 두고 실제 버튼과 입력칸의 이벤트를 호출한다.
type Element = ReactElement<any>
async function screen(state = 'none', signed = false, legacy = '', override = false) {
  calls.length = 0
  const rules = { state, legacy, override, texts: {}, targets: ['merged'], actions: [], defaultTarget: 'merged' }
  rows = [{ account: { id: 'test' }, login: signed ? 'ok' : 'logged_out' }]
  const values: unknown[] = []
  let cursor = 0
  mock.method(React, 'useState', (value: unknown) => {
    const index = cursor++
    if (index >= values.length) values[index] = value
    return [values[index], (next: unknown) => { values[index] = next }]
  })
  const mounted = new Set<number>()
  mock.method(React, 'useEffect', (effect: () => void) => { if (!mounted.has(cursor)) { mounted.add(cursor); effect() } })
  function render() {
    cursor = 0
    const nodes: Element[] = []
    function visit(child: Element) {
      if (!React.isValidElement(child)) return
      nodes.push(child)
      React.Children.forEach(child.type === RulePair ? RulePair(child.props) : child.props.children, visit)
    }
    visit(FirstRun({ rules, onClose: () => calls.push(['close']) }))
    return nodes
  }
  const button = (name: string) => render().find(n => n.type === 'button' && n.props.children === name)
  function click(name: string) {
    const b = button(name)
    assert.ok(b, name)
    assert.ok(!b.props.disabled)
    b.props.onClick()
  }
  assert.ok(button('시작하기'), '계정 목록을 읽기 전에도 보인다')
  await settle()
  return { render, button, click }
}
test.afterEach(() => mock.restoreAll())
const settle = () => new Promise(resolve => setImmediate(resolve))

test('rules step only when there is something to decide', () => {
  for (const state of ['none', 'claudeOnly', 'codexOnly', 'separate']) assert.equal(needsRules({ state, legacy: '' }), true)
  for (const state of ['merged', 'mergedKeep']) {
    assert.equal(needsRules({ state, legacy: '' }), false)
    assert.equal(needsRules({ state, legacy: 'old' }), true)
  }
})

test('skip sign-in opens shared rule editor and saves to merged', async () => {
  const { click, render, button } = await screen()
  click('시작하기')
  assert.ok(render().some(e => e.type === 'AccountCard'))
  click('건너뛰기')
  assert.ok(render().some(e => e.type === RulePair))
  assert.ok(!button('AI와 추가'))
  click('직접 추가')
  const editor = render().find(e => e.type === 'textarea')!
  editor.props.onChange({ target: { value: 'rule' } })
  click('저장')
  await settle()
  assert.deepEqual(calls, [['rules.save', 'rule', 'merged', {}], ['rules.merge', 'skip'], ['close']])
})

test('back and later leave files alone', async () => {
  const { click, button } = await screen('none', true)
  click('시작하기'); click('다음')
  assert.ok(button('AI와 추가'))
  click('이전'); click('나중에')
  await settle()
  assert.deepEqual(calls, [['rules.merge', 'skip'], ['close']])
})

test('merged with no login has only the account step', async () => {
  const { click } = await screen('merged')
  click('시작하기'); click('건너뛰기')
  await settle()
  assert.deepEqual(calls, [['rules.merge', 'skip'], ['close']])
})

for (const state of ['claudeOnly', 'codexOnly', 'separate', 'merged', 'mergedKeep']) test('apply ' + state, async () => {
  const { click, render } = await screen(state, true, 'old')
  click('시작하기'); click('다음')
  const radios = render().filter(e => e.type === 'input')
  assert.equal(radios.length, state.startsWith('merged') ? 0 : 2)
  if (state === 'separate') radios[1].props.onChange()
  click('적용')
  await settle()
  assert.deepEqual(calls, [['rules.merge', state.endsWith('Only') ? 'delete' : 'keep'], ['close']])
})

test('override suppresses merge options', async () => {
  const { click, button } = await screen('separate', true, '', true)
  click('시작하기'); click('다음')
  assert.ok(!button('적용'))
})

test('AI application completes onboarding after saving', async () => {
  const { click, render } = await screen('none', true)
  click('시작하기'); click('다음'); click('AI와 추가')
  await render().find(e => e.type === 'RuleChat')!.props.onApplied()
  assert.deepEqual(calls, [['rules.merge', 'skip'], ['close']])
})

test('failed save leaves editor open without marking asked', async () => {
  const { click, render } = await screen()
  const { api } = require('../src/renderer/src/api')
  mock.method(api, 'invoke', async () => { throw new Error('write failed') })
  click('시작하기'); click('건너뛰기'); click('직접 추가'); click('저장')
  await settle()
  assert.ok(render().some(e => e.type === 'textarea'))
  assert.match(render().find(e => e.props.role === 'alert')!.props.children, /write failed/)
  assert.deepEqual(calls, [])
})
