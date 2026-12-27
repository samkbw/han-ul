import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { workActivityLabel } from '../src/shared/ipc-types'
import { fixture, waitFor } from './fakes'

for (const provider of ['claude', 'codex'] as const) {
  test(`${provider} 공식 입력 확인 전 준비 중, 확인 뒤 리드 작업 중`, async () => {
    const f = fixture()
    const service = f.createService()
    const { id } = service.create(f.project.id, '전송 상태', provider)
    const labels: (string | undefined)[] = []
    service.onLeadWorkChanged = (_id, activity) => labels.push(workActivityLabel(activity))
    let confirm!: () => void
    const confirmed = new Promise<void>(resolve => { confirm = resolve })
    const open = f.adapters[provider].open.bind(f.adapters[provider])
    f.adapters[provider].open = async options => {
      const session = await open(options)
      const send = session.send.bind(session)
      session.send = async function* (text, options) {
        for await (const event of send(text, options)) {
          if (event.t === 'user') {
            await confirmed
            yield provider === 'claude' ? { ...event, id: options!.userMessageId! } : { ...event, clientId: options!.userMessageId }
          } else yield event
        }
      }
      return session
    }
    try {
      service.send(id, '테스트')
      assert.equal(workActivityLabel(service.leadWork(id)), '준비 중')
      await waitFor(() => !!f.adapters[provider].sessions[0]?.sent.length)
      const session = f.adapters[provider].sessions[0]
      assert.equal(workActivityLabel(service.leadWork(id)), '준비 중')
      confirm()
      await waitFor(() => !service.snapshot(id).awaitingFirstUserEcho)
      assert.equal(workActivityLabel(service.leadWork(id)), '리드 작업 중')
      assert.deepEqual(labels.slice(0, 2), ['준비 중', '리드 작업 중'])
      session.emit({ t: 'done', text: '끝' })
      await waitFor(() => !service.snapshot(id).active)
      assert.equal(workActivityLabel(service.leadWork(id)), undefined)
    } finally { confirm(); await f.cleanup() }
  })
}
