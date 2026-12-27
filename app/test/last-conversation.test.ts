import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fixture } from './fakes'
import { lastConversation, replaceLastConversation, saveLastConversation } from '../src/main/store/workspace'

test('last session and account are saved per project, rekeyed, and forgotten on archive', async () => {
  const f = fixture()
  try {
    const a = { id: 'session-a', accountId: 'account-a', provider: 'claude' as const }
    const b = { id: 'session-b', accountId: 'account-b', provider: 'codex' as const }
    assert.equal(lastConversation(f.db, f.project.id), null)
    saveLastConversation(f.db, f.project.id, a)
    saveLastConversation(f.db, 'other-project', b)
    assert.deepEqual(lastConversation(f.db, f.project.id), a)
    replaceLastConversation(f.db, a.id, b)
    assert.deepEqual(lastConversation(f.db, f.project.id), b)
    assert.deepEqual(lastConversation(f.db, 'other-project'), b)
    replaceLastConversation(f.db, b.id, null)
    assert.equal(lastConversation(f.db, f.project.id), null)
    assert.equal(lastConversation(f.db, 'other-project'), null)
  } finally { await f.cleanup() }
})

// The restore rule of 'conversations.last' (ipc.ts): the saved id is opened only if it is in this project's official list
test('restore accepts only this project\'s listed session; other project, missing and archived ones are not restored', async () => {
  const f = fixture()
  try {
    const { addProject } = await import('../src/main/store/projects')
    const { setSessionService } = await import('../src/main/transcript/sessions')
    const { defaultAccount } = await import('../src/main/conversation')
    const otherCwd = path.join(f.dir, 'other'); mkdirSync(otherCwd)
    const other = addProject(f.db, 'other', otherCwd)
    const owner = new Map<string, string>([['mine', f.project.path], ['theirs', other.path], ['archived', f.project.path]])
    const service = f.createService()
    setSessionService(f.db, {
      async listSessions(_account, cwd) { return [...owner].filter(([, c]) => c === cwd).map(([id]) => ({ id, title: id, lastModified: 1 })) },
      async readMessages() { return [] },
      async archive(_account, id) { owner.delete(id) }
    })
    const restore = async (projectId: string) => {
      const last = lastConversation(f.db, projectId)
      return last && (await service.list(projectId)).some(c => c.id === last.id) ? last.id : null
    }
    const accountId = defaultAccount(f.db, 'claude').id
    const save = (projectId: string, id: string) => saveLastConversation(f.db, projectId, { id, accountId, provider: 'claude' })
    save(f.project.id, 'mine'); save(other.id, 'theirs')
    assert.equal(await restore(f.project.id), 'mine')
    assert.equal(await restore(other.id), 'theirs', '프로젝트마다 따로 저장한다')
    save(f.project.id, 'theirs')
    assert.equal(await restore(f.project.id), null, '다른 프로젝트의 세션은 받지 않는다')
    save(f.project.id, 'gone')
    assert.equal(await restore(f.project.id), null, '없어진 세션이면 새 대화')
    save(f.project.id, 'archived')
    await service.list(f.project.id)
    assert.equal(await service.delete('archived'), true)
    assert.equal(lastConversation(f.db, f.project.id), null, '보관한 대화는 값도 지운다')
    assert.equal(lastConversation(f.db, other.id)?.id, 'theirs')
  } finally { await f.cleanup() }
})
