import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { applyUsage, readDefaultUsage, usageBody, withUsage, withoutUsage } from '../src/main/rules/usageSection'
import { leadInstructions } from '../src/main/conversation/instructions'
import { exactRuleDuplicates, parseUsageReview, reviewUsageRules, rulesFingerprint } from '../src/main/rules/usageReview'
import type { Adapter, AiEvent, OpenOptions } from '../src/main/adapters/types'
import { codexExecArgs } from '../src/main/adapters/codexExec'

test('사용량 규칙 본문을 비우거나 고치면 변경으로 보고 읽은 값으로 돌아가면 변경 표시를 지운다', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: {} } })
  try {
    const { usageRulesChanged } = require('../src/renderer/src/components/UsageRules')
    assert.equal(usageRulesChanged(null, ''), false)
    assert.equal(usageRulesChanged('', ''), false)
    assert.equal(usageRulesChanged('* 옛 규칙', '* 새 규칙'), true)
    assert.equal(usageRulesChanged('* 옛 규칙', ''), true)
    assert.equal(usageRulesChanged('* 옛 규칙', '* 옛 규칙'), false)
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('사용량 규칙은 전역 규칙의 "# 사용량" 묶음: 찾기·바꾸기·추가·빼기, 바깥 줄 고치기와 함께 저장, 리드 안내에 따로 넣지 않음', () => {
  const text = '# 전역 규칙\r\n\r\n* 반복 호출 금지\r\n* 다른 규칙\r\n\r\n# 사용량\r\n\r\n* 옛 규칙\r\n\r\n# 서버 로그\r\n\r\n* 로그\r\n'
  assert.equal(usageBody(text), '* 옛 규칙')
  assert.equal(withUsage(text, '* 새 규칙'), text.replace('* 옛 규칙', '* 새 규칙'))
  assert.equal(withoutUsage(text).includes('옛 규칙'), false)
  assert.equal(withUsage('# 전역\n* a\n', '* b'), '# 전역\n* a\n\n# 사용량\n\n* b\n')
  assert.equal(usageBody(withUsage(text, '')), '')
  const saved = applyUsage(text, [{ existing: '반복 호출 금지', replacement: '' }], '* 묶어서 한 번에')
  assert.equal(saved, '# 전역 규칙\r\n\r\n* 다른 규칙\r\n\r\n# 사용량\r\n\r\n* 묶어서 한 번에\r\n\r\n# 서버 로그\r\n\r\n* 로그\r\n')
  assert.ok(readDefaultUsage().startsWith('* '))
  const dir = mkdtempSync(path.join(tmpdir(), 'usage-rules-'))
  try { for (const solo of [false, true]) assert.doesNotMatch(leadInstructions(dir, solo), /Usage rules/) }
  finally { rmSync(dir, { recursive: true, force: true }) }
})

test('review identifies equivalent list formatting, validates findings, and detects changes in its sources', () => {
  const sources = [{ label: '전역', body: '* 묶어서 한 번에 확인한다.' }]
  const duplicates = exactRuleDuplicates('1. 묶어서  한 번에 확인한다.\r\n2. 새로운 규칙', sources)
  assert.equal(duplicates.length, 1)
  assert.equal(duplicates[0].source, '전역')
  assert.notEqual(rulesFingerprint(sources), rulesFingerprint([{ ...sources[0], body: '외부 수정' }]))
  const findings = [{ rule: '직접 실행', source: '전역', existing: '반드시 위임', reason: '동일 작업에 상반된 지시' }]
  assert.deepEqual(parseUsageReview(JSON.stringify({ duplicates: [], conflicts: findings })).conflicts, findings)
  assert.throws(() => parseUsageReview('{"duplicates":[]}'), /검토 결과/)
  const args = codexExecArgs({ reviewOnly: true })
  assert.deepEqual(args.slice(args.indexOf('--sandbox'), args.indexOf('--sandbox') + 2), ['--sandbox', 'read-only'])
  assert.ok(args.includes('--ephemeral'))
  assert.ok(!args.includes('--dangerously-bypass-approvals-and-sandbox'))
})

test('usage review sends one read-only turn and parses its final reply instead of the accumulated result', async () => {
  let sent = 0, closed = 0
  const summary = '{"duplicates":[],"conflicts":[]}'
  const adapter = {
    async open(options: OpenOptions) {
      assert.equal(options.reviewOnly, true)
      return {
        ready: Promise.resolve(), onPermission() {}, async close() { closed++ },
        async *send(): AsyncIterable<AiEvent> {
          sent++
          yield { t: 'reply', id: 'intro', text: '검토합니다.' }
          yield { t: 'reply', id: 'report', text: summary }
          yield { t: 'done', text: '검토합니다.\n' + summary }
        }
      }
    }
  } as unknown as Adapter
  assert.deepEqual(await reviewUsageRules(adapter, { id: 'review', provider: 'codex', name: '', home: '.' }, '.', '1. 규칙', []),
    { duplicates: [], conflicts: [], edits: [], unresolved: [] })
  assert.equal(sent, 1)
  assert.equal(closed, 1)
})

test('사용량 규칙 검토: 다른 규칙 파일 고치기 제안은 실제 한 줄일 때만 받고, 줄 머리를 지키며 적용한다', async () => {
  const { validEdits, applyEdits, unresolvedConflicts } = await import('../src/main/rules/usageReview')
  const sources = [{ label: '전역 AGENTS.md', body: '# 규칙\n* 반복 호출 금지(묶어서)\n* 다른 규칙\n', file: 'g.md' }, { label: '비교만', body: '* 반복 호출 금지(묶어서)' }]
  const edits = validEdits([
    { source: '전역 AGENTS.md', existing: '반복 호출 금지(묶어서)', replacement: '', reason: '중복' },
    { source: '전역 AGENTS.md', existing: '없는 줄', replacement: 'x', reason: '' },
    { source: '비교만', existing: '반복 호출 금지(묶어서)', replacement: '', reason: '' }
  ], sources)
  assert.equal(edits.length, 1); assert.equal(edits[0].file, 'g.md')
  assert.equal(applyEdits('# 규칙\r\n* 반복 호출 금지(묶어서)\r\n* 다른 규칙\r\n', edits), '# 규칙\r\n* 다른 규칙\r\n')
  assert.equal(applyEdits('1. 다른 규칙\n', [{ existing: '다른 규칙', replacement: '고친 규칙' }]), '1. 고친 규칙\n')
  assert.throws(() => applyEdits('x\n', edits), /다시 검토/)
  const conflict = { rule: 'r', source: '전역 AGENTS.md', existing: '* 반복 호출 금지(묶어서)', reason: '' }
  assert.equal(unresolvedConflicts({ conflicts: [conflict], edits }).length, 0)
  assert.equal(unresolvedConflicts({ conflicts: [{ ...conflict, source: '비교만' }], edits }).length, 1)
})
