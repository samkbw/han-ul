import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Conversations } from '../src/main/conversation'
import { fixture } from './fakes'

// 작업 중 종료된 DB로 시작: 생성 중 알림이 아직 만들어지지 않은 conversations를 건드리면 안 된다(TDZ로 시작 멈춤)
test('startup with interrupted running task notifies only after start()', async () => {
  const f = fixture()
  const made: Conversations[] = []
  try {
    const c = f.createService().create(f.project.id, 'lead', 'claude')
    f.db.prepare("INSERT INTO tasks(id,conversation_id,title,files,status,started_at) VALUES('left-running',?,'시험','[]','running',0)").run(c.id)
    const seen: string[] = []
    // ipc.ts처럼 콜백이 생성 중인 const를 참조한다
    const conversations: Conversations = new Conversations(f.db, f.dir, f.permissions, id => { void conversations.startedAt(id); seen.push(id) }, f.adapters)
    made.push(conversations)
    assert.equal(seen.length, 0)
    assert.equal((f.db.prepare("SELECT status FROM tasks WHERE id='left-running'").get() as { status: string }).status, 'stopped')
    // 아직 열지 않은 대화: 오류 없이 저장만 하고, 대화를 열면 한 번 보인다
    const notices = () => conversations.snapshot(c.id).messages.filter(m => /자동으로 다시 실행하지 않습니다/.test(m.text)).length
    conversations.orchestra.start()
    assert.equal(notices(), 1)
    conversations.orchestra.start()
    assert.equal(notices(), 1)
  } finally { for (const s of made) await s.close(); await f.cleanup() }
})
