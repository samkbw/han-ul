import './helpers/i18n'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { leadInstructions } from '../src/main/conversation/instructions'
import { log } from '../src/main/log'
import { chooseWorker, delegationNote, headroom, weeklyWarning, type Candidate } from '../src/main/orchestra/choice'
import { parseWorkerDraft, readWorkerRules, resetWorkerRules, saveWorkerRules } from '../src/main/orchestra/workerRules'
import type { Adapter, AiEvent, OpenOptions, PermissionHandler } from '../src/main/adapters/types'
import { draftWorkerRules } from '../src/main/rules/workerDraft'
import { fixture, waitFor } from './fakes'

test('팀원 규칙은 읽은 값과 기준 또는 본문이 다를 때만 저장할 변경으로 본다', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { api: {} } })
  try {
    const { workerRulesChanged } = require('../src/renderer/src/components/WorkerRules')
    const loaded = { leadMarginPercent: 30, teammateStopPercent: 90, weeklyWarnPercent: 80, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: '팀원 규칙\r\n' }
    assert.equal(workerRulesChanged(null, '', '', '', false, false, ''), false)
    assert.equal(workerRulesChanged(loaded, '30.0', '90.0', '80.0', false, false, '팀원 규칙\n'), false)
    assert.equal(workerRulesChanged(loaded, '37.5', '90', '80', false, false, '팀원 규칙\n'), true)
    assert.equal(workerRulesChanged(loaded, '30', '90', '80', false, true, '팀원 규칙\n'), true)
    assert.equal(workerRulesChanged(loaded, '30', '91', '80', false, false, '팀원 규칙\n'), true)
    assert.equal(workerRulesChanged(loaded, '30', '90', '80', false, false, '바꾼 규칙\n'), true)
    assert.equal(workerRulesChanged({ ...loaded, leadMarginPercent: 0 }, '', '90', '80', false, false, '팀원 규칙\n'), true)
    assert.equal(workerRulesChanged({ ...loaded, teammateStopPercent: 0 }, '30', '', '80', false, false, '팀원 규칙\n'), true)
    assert.equal(workerRulesChanged(loaded, '30', '90', '85', false, false, '팀원 규칙\n'), true)
    assert.equal(workerRulesChanged({ ...loaded, weeklyWarnPercent: 0 }, '30', '90', '', false, false, '팀원 규칙\n'), true)
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('팀원 규칙 초안은 맨 위의 기준 두 개와 본문을 읽고 범위 밖 기준을 거절한다', () => {
  assert.deepEqual(parseWorkerDraft('---\r\nleadMarginPercent: 37.5\r\nteammateStopPercent: 92.5\r\nweeklyWarnPercent: 75\r\nfreeAccountsFirst: true\r\nunlimitedAccountsFirst: false\r\n---\r\n새 규칙\r\n'),
    { leadMarginPercent: 37.5, teammateStopPercent: 92.5, weeklyWarnPercent: 75, freeAccountsFirst: true, unlimitedAccountsFirst: false, body: '새 규칙\r\n' })
  assert.deepEqual(parseWorkerDraft('---\nleadMarginPercent: 0\nteammateStopPercent: 100\nweeklyWarnPercent: 0\nfreeAccountsFirst: false\nunlimitedAccountsFirst: false\n---'), { leadMarginPercent: 0, teammateStopPercent: 100, weeklyWarnPercent: 0, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: '' })
  assert.throws(() => parseWorkerDraft('새 규칙'), /초안 맨 위/)
  for (const margin of ['-1', '101', 'Infinity', '30\nleadMarginPercent: 40']) {
    assert.throws(() => parseWorkerDraft(`---\nleadMarginPercent: ${margin}\nteammateStopPercent: 90\nweeklyWarnPercent: 80\nfreeAccountsFirst: false\nunlimitedAccountsFirst: false\n---\n새 규칙`), /0~100/)
  }
  assert.throws(() => parseWorkerDraft('---\nleadMarginPercent: 30\nteammateStopPercent: 101\nweeklyWarnPercent: 80\n---'), /팀원.*0~100/)
  assert.throws(() => parseWorkerDraft('---\nleadMarginPercent: 30\nteammateStopPercent: 90\nteammateStopPercent: 95\nweeklyWarnPercent: 80\n---'), /팀원.*0~100/)
  assert.throws(() => parseWorkerDraft('---\nleadMarginPercent: 30\nteammateStopPercent: 90\n---'), /7일.*0~100/)
  assert.throws(() => parseWorkerDraft('---\nleadMarginPercent: 30\nteammateStopPercent: 90\nweeklyWarnPercent: 80\nfreeAccountsFirst: false\nunlimitedAccountsFirst: false\nfile: AGENTS.md\n---'), /다섯 기준만/)
  assert.throws(() => parseWorkerDraft('---\nleadMarginPercent: 30\nteammateStopPercent: 90\nweeklyWarnPercent: 80\nfreeAccountsFirst: yes\nunlimitedAccountsFirst: false\n---'), /true 또는 false/)
})

test('팀원 규칙 대화는 현재 팀원 규칙과 앞선 대화만 보내고 저장 없이 초안을 미리 보여 준다', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-team-draft-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const saved = saveWorkerRules(dir, { leadMarginPercent: 30, teammateStopPercent: 90, weeklyWarnPercent: 80, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: '현재 규칙\r\n' })
  const original = readFileSync(saved.file, 'utf8')
  const history = [{ role: 'user' as const, text: '팀원 규칙을 다듬자' }, { role: 'lead' as const, text: '어느 값을 바꿀까요?' }]
  const request = '팀원에게 그만 맡기는 기준을 92.5로 바꿔 줘.'
  const reply = '기준을 조정하는 초안입니다.\n\x60\x60\x60hanul-rules\n---\nleadMarginPercent: 30\nteammateStopPercent: 92.5\nweeklyWarnPercent: 80\nfreeAccountsFirst: false\nunlimitedAccountsFirst: false\n---\n현재 규칙\n\x60\x60\x60'
  let permission: PermissionHandler | undefined
  let closed = false
  const adapter = {
    async open(options: OpenOptions) {
      assert.equal(options.reviewOnly, true)
      assert.match(options.instructions, /team rules file \(worker-rules\.md\) only/)
      assert.match(options.instructions, /display language \(ko\)/)
      assert.equal(options.mcpServers, undefined)
      return {
        ready: Promise.resolve(),
        onPermission(handler: PermissionHandler) { permission = handler },
        async close() { closed = true },
        async *send(prompt: string): AsyncIterable<AiEvent> {
          assert.deepEqual(JSON.parse(prompt), { currentRules: original, history, request })
          yield { t: 'reply', id: 'draft', text: reply }
        }
      }
    }
  } as unknown as Adapter
  const result = await draftWorkerRules(adapter, { id: 'draft', provider: 'codex', name: '', home: dir }, dir, saved, history, request)
  assert.ok(permission)
  assert.equal(await permission({} as Parameters<PermissionHandler>[0]), 'deny')
  assert.equal(closed, true)
  assert.deepEqual(result, {
    reply,
    current: { leadMarginPercent: 30, teammateStopPercent: 90, weeklyWarnPercent: 80, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: '현재 규칙\r\n' },
    proposed: { leadMarginPercent: 30, teammateStopPercent: 92.5, weeklyWarnPercent: 80, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: '현재 규칙\r\n' }
  })
  assert.equal(readFileSync(saved.file, 'utf8'), original)
})

const leadId = 'lead'
const now = Date.now()
const candidate = (id: string, percent: number, provider: 'claude' | 'codex' = 'claude', hours = 1, weekly = 0): Candidate => ({
  account: { id, provider, name: id, home: id, workerModel: 'default' },
  usage: { checkedAt: now, windows: [
    { label: 'five_hour', key: 'five_hour', percent, resetsAt: now / 1000 + hours * 3600 },
    { label: 'seven_day', key: 'seven_day', percent: weekly }
  ] }
})
const defaults = path.join(__dirname, '../resources/worker-rules.default.md')

test('리드와 팀원을 5시간 남은 %로 비교해 차이가 기준 이상이면 리드를 선택한다', () => {
  const lead = candidate(leadId, 20, 'claude', 2)
  const best = candidate('팀원 A', 40, 'codex', 1)
  const other = candidate('팀원 B', 85)
  assert.equal(headroom(lead.usage), 80)
  assert.equal(headroom(best.usage), 60)
  assert.equal(chooseWorker([lead, other, best], leadId, undefined, 21), best)
  assert.equal(chooseWorker([lead, other, best], leadId, undefined, 20), lead)
  assert.equal(chooseWorker([lead, other, best], leadId), lead)
  // 초기화까지 남은 시간은 고르기에 쓰지 않는다
  assert.equal(chooseWorker([candidate('팀원 C', 50, 'codex', 5), candidate('팀원 D', 60, 'codex', 1)], leadId)?.account.id, '팀원 C')
})

test('7일 사용량은 고르기에 쓰지 않고 경고 기준 이상이면 주의만 표시한다', () => {
  const lead = candidate(leadId, 60)
  const weeklyHigh = candidate('팀원', 10, 'codex', 1, 85)
  assert.equal(headroom(weeklyHigh.usage), 90)
  assert.equal(chooseWorker([lead, weeklyHigh], leadId), weeklyHigh)
  assert.equal(weeklyWarning(weeklyHigh.usage), 85)
  assert.equal(weeklyWarning(weeklyHigh.usage, 90), undefined)
  assert.equal(weeklyWarning(candidate('팀원', 10, 'codex', 1, 79).usage), undefined)
  assert.equal(delegationNote([lead, weeklyHigh]), '팀원 seven-day usage warning (85%)')
  assert.equal(delegationNote([lead, weeklyHigh], 90), undefined)
  assert.equal(headroom(candidate('팀원', 10, 'codex', 1, 99).usage), -1)
})

test('한도 계정을 제외하고 지정한 AI 또는 계정 안에서 선택한다', () => {
  const lead = candidate(leadId, 10)
  const teammate = candidate('팀원', 100, 'codex')
  assert.equal(chooseWorker([lead, teammate], leadId), lead)
  assert.equal(chooseWorker([lead, teammate], leadId, 'Codex'), undefined)
  const claude = candidate('Claude 팀원', 19)
  const codex = candidate('Codex 팀원', 1, 'codex')
  assert.equal(chooseWorker([lead, claude, codex], leadId, 'Claude'), claude)
  assert.equal(chooseWorker([lead, claude, codex], leadId, 'Codex'), codex)
  assert.equal(chooseWorker([lead, claude, codex], leadId, leadId), lead)
})

test('파일이 없으면 원본으로 생성하고 기존 파일은 그대로 읽는다', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-worker-rules-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { file, leadMarginPercent, teammateStopPercent, weeklyWarnPercent } = readWorkerRules(dir)
  assert.equal(leadMarginPercent, 10)
  assert.equal(teammateStopPercent, 90)
  assert.equal(weeklyWarnPercent, 80)
  assert.deepEqual(readFileSync(file), readFileSync(defaults))

  const custom = '---\r\nleadMarginPercent: 37.5\r\n---\r\n직접 고친 규칙\r\n'
  writeFileSync(file, custom, 'utf8')
  assert.deepEqual(readWorkerRules(dir), { file, leadMarginPercent: 37.5, teammateStopPercent: 90, weeklyWarnPercent: 80, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: '직접 고친 규칙\r\n' })
  assert.equal(readFileSync(file, 'utf8'), custom)
  assert.ok(leadInstructions(dir).includes(`Teammate rules (user-editable file ${file}; edit that file when the user asks to change teammate rules):\nleadMarginPercent: 37.5\nteammateStopPercent: 90\nweeklyWarnPercent: 80\nfreeAccountsFirst: false\nunlimitedAccountsFirst: false\n직접 고친 규칙`))

  const edited = { leadMarginPercent: 0, teammateStopPercent: 92.5, weeklyWarnPercent: 70, freeAccountsFirst: true, unlimitedAccountsFirst: false, body: '# 새 규칙\n' }
  assert.deepEqual(saveWorkerRules(dir, edited), { file, ...edited })
  assert.deepEqual(readWorkerRules(dir), { file, ...edited })
  const reset = resetWorkerRules(dir)
  assert.equal(reset.leadMarginPercent, 10)
  assert.equal(reset.teammateStopPercent, 90)
  assert.deepEqual(readFileSync(file), readFileSync(defaults))
})

test('잘못된 기준은 경고하고 30을 쓰며 본문과 원본을 유지한다', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-worker-rules-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const warn = t.mock.method(log, 'warn', () => {})
  const file = path.join(dir, 'worker-rules.md')
  for (const value of ['문자', '', '-1', '101', '"20"', 'Infinity', 'NaN']) {
    const text = `---\nleadMarginPercent: ${value}\n---\n사용자 본문\n`
    writeFileSync(file, text, 'utf8')
    assert.deepEqual(readWorkerRules(dir), { file, leadMarginPercent: 10, teammateStopPercent: 90, weeklyWarnPercent: 80, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: '사용자 본문\n' })
    assert.equal(readFileSync(file, 'utf8'), text)
  }
  assert.equal(warn.mock.callCount(), 7)
  const invalidStop = '---\nleadMarginPercent: 30\nteammateStopPercent: Infinity\n---\n사용자 본문\n'
  writeFileSync(file, invalidStop, 'utf8')
  assert.equal(readWorkerRules(dir).teammateStopPercent, 90)
  assert.equal(readFileSync(file, 'utf8'), invalidStop)
  assert.equal(warn.mock.callCount(), 8)
  assert.throws(() => saveWorkerRules(dir, { leadMarginPercent: 30, teammateStopPercent: -1, weeklyWarnPercent: 80, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: '' }), /팀원.*0~100/)
})

test('배정마다 기준 파일을 다시 읽고 모두 한도면 맡길 계정 없음 오류를 남긴다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '배정', 'claude')
    const { claude: lead, codex: teammate } = f.adapters
    const usage = (percent: number) => async () => candidate('fixture', percent).usage
    lead.readUsage = usage(10)
    teammate.readUsage = usage(19)
    const dispatch = (title: string) => service.orchestra.dispatch(conversation.id, [{ title, prompt: `${title}. 읽기 전용 작업.`, files: [], readOnly: true }]).taskIds[0]
    const status = (id: string) => service.orchestra.status(conversation.id, id)[0]?.status
    const first = dispatch('팀원 배정')
    await waitFor(() => !!teammate.sessions[0]?.sent.length)
    teammate.sessions[0].emit({ t: 'done', text: '완료' })
    await waitFor(() => status(first) === 'done')

    saveWorkerRules(f.dir, { leadMarginPercent: 9, teammateStopPercent: 90, weeklyWarnPercent: 80, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: '기준 변경' })
    const second = dispatch('리드 배정')
    const leadWorker = () => lead.sessions[lead.opens.findIndex(open => open.role === 'worker')]
    await waitFor(() => !!leadWorker()?.sent.length)
    leadWorker().emit({ t: 'done', text: '완료' })
    await waitFor(() => status(second) === 'done')

    saveWorkerRules(f.dir, { leadMarginPercent: 9, teammateStopPercent: 19, weeklyWarnPercent: 80, freeAccountsFirst: false, unlimitedAccountsFirst: false, body: '팀원 기준 변경' })
    const { taskIds: [blocked] } = service.orchestra.dispatch(conversation.id, [
      { title: '팀원 기준 적용', prompt: '읽기 전용 작업입니다.', files: [], readOnly: true, worker: 'codex' }
    ])
    const blockedResult = await service.orchestra.wait(conversation.id, blocked, 2)
    assert.equal(blockedResult.status, 'error')
    assert.match(blockedResult.result ?? '', /Cannot assign codex/)

    service.orchestra.candidates = async () => [candidate(leadId, 100), candidate('팀원', 100)]
    const third = dispatch('전원 한도')
    const outcome = await service.orchestra.wait(conversation.id, third, 2)
    assert.equal(outcome.status, 'error')
    assert.match(outcome.result ?? '', /No eligible account/)
  } finally { await f.cleanup() }
})

test('팀원 규칙 저장: 화면이 읽은 뒤 파일이 바뀌었으면 덮어쓰지 않는다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'worker-guard-'))
  try {
    const before = readWorkerRules(dir)
    saveWorkerRules(dir, { ...before, teammateStopPercent: 95 })
    assert.throws(() => saveWorkerRules(dir, { ...before, body: '옛 화면 내용\n' }, before), /팀원 규칙 파일이 그사이 바뀌었습니다/)
    assert.equal(readWorkerRules(dir).teammateStopPercent, 95)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
