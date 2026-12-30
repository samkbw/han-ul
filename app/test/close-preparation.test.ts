import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EditorSessions, closeDecision } from '../src/main/window'
import { confirmModels } from '../src/renderer/src/workspace/workingCopies'

test('a split model is asked once and final cancellation prevents every save', async () => {
  const asked: string[] = []
  const result = await confirmModels(['a', 'a', 'b', 'c'], () => 1, async id => {
    asked.push(id)
    return id === 'a' ? 'save' : id === 'b' ? 'discard' : 'cancel'
  }, async () => assert.fail(), () => true, () => assert.fail())
  assert.equal(result, undefined)
  assert.deepEqual(asked, ['a', 'b', 'c'])
})

test('failed save or changed model cancels close', async () => {
  for (const changed of [false, true]) {
    let version = 1
    let warned = false
    assert.equal(await confirmModels(['a'], () => version, async () => {
      if (changed) version++
      return 'save'
    }, async () => false, () => true, () => { warned = true }), undefined)
    assert.equal(warned, changed)
  }
})

test('one failed backup resumes all windows and only the requested sender can acknowledge', async () => {
  const sessions = new EditorSessions()
  const events: string[] = []
  for (const id of [1, 2]) {
    sessions.connect(id, (mode, token) => {
      events.push(mode + id)
      sessions.reply(3, token, true)
      sessions.reply(id, token, id === 1)
    })
    sessions.state(id, true, true)
  }
  assert.equal(await sessions.prepareAll(), false)
  assert.deepEqual(events, ['backup1', 'backup2', 'resume1', 'resume2'])
  sessions.disconnect(2)
  assert.equal(await sessions.prepareAll(), true)
})

test('exit never waits for a window whose text is already backed up, and closing a frozen window releases it', async () => {
  const sessions = new EditorSessions()
  const sent: string[] = []
  sessions.connect(1, mode => { sent.push(mode) })
  sessions.state(1, true, false)
  assert.equal(await sessions.prepareAll(), true)
  assert.deepEqual(sent, ['backup'])
  sessions.connect(1, () => {})
  sessions.state(1, true, true)
  const exit = sessions.prepareAll()
  await new Promise(resolve => setImmediate(resolve))
  sessions.disconnect(1)
  assert.equal(await exit, true)
})

test('exit waits for an open save question; another window can still close', async () => {
  const sessions = new EditorSessions()
  const events: string[] = []
  let answer!: () => void
  void sessions.closing(async () => {
    await new Promise<void>(resolve => { answer = resolve })
    events.push('answered')
  })
  await sessions.closing(async () => { events.push('other') })
  const exit = sessions.prepareAll().then(() => { events.push('exit') })
  answer()
  await exit
  assert.deepEqual(events, ['other', 'answered', 'exit'])
  assert.equal(closeDecision('mini', true, 'tray', false), 'hide')
  assert.equal(closeDecision('main', false, 'quit', false), 'quit')
})
