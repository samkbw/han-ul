import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, waitFor } from './fakes'

test('held input is sent only to the chosen new lead; active work gets an advisory', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const lead = service.create(f.project.id, '대화', 'codex')
    const candidate = service.create(f.project.id, '후보', 'claude')
    const now = Date.now()
    const resetsAt = Math.ceil(now / 1000) + 3600
    service['accounts'].rememberUsage(lead.leadAccountId!, { checkedAt: now, windows: [{ label: '5시간', minutes: 300, percent: 80, resetsAt }] })
    service['accounts'].rememberUsage(candidate.leadAccountId!, { checkedAt: now, windows: [{ label: 'five_hour', key: 'five_hour', percent: 22, resetsAt }] })

    service.send(lead.id, 'ongoing work')
    await waitFor(() => f.adapters.codex.sessions[0]?.sent.length === 1)
    const noticeDuringWork = service['leadUsageNotice'](service.currentId(lead.id))
    assert.equal(noticeDuringWork?.busy, true)
    assert.equal(noticeDuringWork?.target, undefined)
    f.adapters.codex.sessions[0].emit({ t: 'done', text: 'done' })
    await waitFor(() => !service.snapshot(service.currentId(lead.id)).active)

    const offered = await service.sendFromComposer(lead.id, 'held message')
    assert.equal(offered.sent, false)
    assert.equal(offered.notice?.target?.id, candidate.leadAccountId)
    assert.deepEqual(f.adapters.codex.sessions[0].sent, ['ongoing work'])
    assert.equal(f.adapters.claude.sessions.length, 0)

    const sent = await service.sendFromComposer(lead.id, 'held message', [], false, { action: 'switch', notice: offered.notice! })
    assert.equal(sent.sent, true)
    assert.equal(sent.account?.id, candidate.leadAccountId)
    await waitFor(() => f.adapters.claude.sessions[0]?.sent.length === 1)
    assert.deepEqual(f.adapters.claude.sessions[0].sent, ['held message'])
    assert.deepEqual(f.adapters.codex.sessions[0].sent, ['ongoing work'])
    f.adapters.claude.sessions[0].emit({ t: 'done', text: 'done' })
  } finally { await f.cleanup() }
})


test('팀 사용 방식 선택 전후에는 리드 안내가 겹치지 않는다', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const chat = service.create(f.project.id, 'lead', 'claude')
    const usage = (percent: number) => ({ checkedAt: Date.now(), windows: [{ label: '5시간', minutes: 300, percent }] })
    f.adapters.claude.readUsage = async () => usage(92)
    f.adapters.codex.readUsage = async () => usage(95)
    const notice = () => service['leadUsageNotice'](chat.id)
    assert.equal((await service.orchestra.teamMode(chat.id)).phase, 'waiting')
    assert.equal(notice(), undefined)
    await service.orchestra.chooseLimit(chat.id, { kind: 'continue' })
    assert.equal(notice(), undefined)
    await service.orchestra.setKeepTeam(chat.id, false)
    await service.orchestra.chooseLimit(chat.id, { kind: 'leadOnly' })
    assert.equal(notice(), undefined)
    f.adapters.codex.readUsage = async () => usage(10)
    await service.orchestra.teamMode(chat.id)
    assert.ok(notice())
  } finally { await f.cleanup() }
})


test('일부 팀원이 돌아오면 리드 80% 안내를 다시 표시한다', async () => {
  const { usagePrompt } = await import('../src/shared/leadUsage')
  assert.equal(usagePrompt('partial'), 'lead')
  for (const phase of ['continue', 'leadOnly', 'teammateOnly'] as const) assert.equal(usagePrompt(phase), 'none')
  assert.equal(usagePrompt('waiting'), 'team')
})
