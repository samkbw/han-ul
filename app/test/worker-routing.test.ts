import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture } from './fakes'

const input = { title: '기록', prompt: 'Write ok.', files: ['note.txt'] }

test('dispatch rejects keys outside the tool schema instead of silently auto-assigning (provider:codex went to Claude)', async () => {
  const f = fixture()
  try {
    const service = f.createService()
    const conversation = service.create(f.project.id, '총괄', 'claude')
    assert.throws(() => service.orchestra.dispatch(conversation.id, [{ ...input, provider: 'codex' } as any]), /Unknown fields: provider.*worker/)
    assert.equal(service.orchestra.status(conversation.id).length, 0)
  } finally { await f.cleanup() }
})
