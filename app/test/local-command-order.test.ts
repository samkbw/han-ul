import './helpers/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import type { SpawnCli } from '../src/main/adapters/process'
import type { AiEvent } from '../src/main/adapters/types'
import { mapClaudeMessages } from '../src/main/transcript'
import { withLocalCommands } from '../src/main/transcript/local-command'
import { handle } from '../src/main/sessions/claude-reader'
import { applyEchoMessages, applyTranscriptEvent, mergeTranscript, type Message } from '../src/shared/ipc-types'
import { echoMessages } from '../src/main/transcript'

class FakeChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough()
  exitCode: number | null = null; signalCode: string | null = null
  stdin = new Writable({ write: (_c, _e, done) => done() })
  emitMessage(message: unknown): void { this.stdout.write(JSON.stringify(message) + '\n') }
  exit(): void { this.exitCode = 0; this.emit('exit', 0, null); this.stdout.end(); this.stderr.end(); this.emit('close', 0, null) }
  kill(): boolean { this.exit(); return true }
}
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

// 실제 CLI(2026-12-04, /config) 스트림 순서: 합성 assistant(local_command_source) → 사용자 되돌림 → result(local_command)
const stdout = '<local-command-stdout>Usage: /config key=value</local-command-stdout>'

test('live: local command output is shown after the user message', async () => {
  const child = new FakeChild()
  const spawn: SpawnCli = () => child as unknown as ChildProcessWithoutNullStreams
  const session = await new ClaudeAdapter(spawn).open({ acc: { id: 'a', provider: 'claude', name: 't', home: 'C:\\h' }, cwd: 'C:\\p', role: 'lead', instructions: '' })
  try {
    const events: AiEvent[] = []
    const done = (async () => { for await (const e of session.send('/config ')) events.push(e) })(); await tick()
    child.emitMessage({ type: 'assistant', uuid: 'synthetic', parent_tool_use_id: null, local_command_source: stdout, local_command_run: { command: 'config', args: '' },
      message: { id: 'synthetic-msg', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'Usage: /config key=value' }] } })
    child.emitMessage({ type: 'user', uuid: 'u', isReplay: true, parent_tool_use_id: null, message: { role: 'user', content: '<command-name>/config</command-name>' } })
    child.emitMessage({ type: 'result', subtype: 'success', is_error: false, local_command: 'config', user_message_uuid: 'u', result: stdout })
    await done
    const shown = events.filter(e => e.t === 'user' || e.t === 'reply' || e.t === 'text').map(e => `${e.t}:${(e as any).id}`)
    assert.deepEqual(shown, ['user:u', 'reply:u:local-command'])
    let items: Message[] = []
    for (const e of events) {
      if (e.t === 'user') items = applyEchoMessages(items, echoMessages(e, 'a', 'claude'))
      if (e.t === 'reply') items = applyTranscriptEvent(items, e, 'a', 'claude')
    }
    assert.deepEqual(items.map(m => m.role), ['user', 'lead'])
    assert.equal(items[1].text, 'Usage: /config key=value')
  } finally { child.exit() }
})

test('history: official records keep user message before command output and match the live reply ID', () => {
  // 공식 기록 순서 그대로(caveat → 명령 → system/local_command)
  const records = [
    { type: 'user', uuid: 'c', parentUuid: 'p', isMeta: true, timestamp: '2026-12-04T01:24:50.963Z', message: { role: 'user', content: '<local-command-caveat>x</local-command-caveat>' } },
    { type: 'user', uuid: 'u', parentUuid: 'c', timestamp: '2026-12-04T01:24:50.892Z', message: { role: 'user', content: '<command-name>/config</command-name>\n<command-message>config</command-message>\n<command-args></command-args>' } },
    { type: 'system', subtype: 'local_command', uuid: 'o', parentUuid: 'u', timestamp: '2026-12-04T01:24:50.962Z', content: stdout }
  ]
  const history = mapClaudeMessages(withLocalCommands(records.slice(0, 2), records), 'a')
  assert.deepEqual(history.map(m => m.role), ['user', 'lead'])
  assert.ok(history[1].sourceIds?.includes('u:local-command'))
  const live: Message[] = [
    { id: 'u', role: 'user', kind: null, text: '/config', accountId: 'a', provider: 'claude', createdAt: 1 },
    { id: 'u:local-command', role: 'lead', kind: null, text: 'Usage', accountId: 'a', provider: 'claude', createdAt: 2 }
  ]
  assert.deepEqual(mergeTranscript(history, live).map(m => m.id), ['u', 'o'])
})

const stderr = '<local-command-stderr>Command failed</local-command-stderr>'
const empty = '<local-command-stdout> \n </local-command-stdout>'
const compact = '<local-command-stdout>PostCompact hook completed</local-command-stdout>'
const pasted = stdout + '\n\n이멘트가 보임 버그'
const user = (uuid: string, content: string) => ({ type: 'user', uuid, message: { role: 'user', content } })

test('history: restores the CLI output flag and input source by UUID', async () => {
  const records = [
    user('command', '/model'),
    { ...user('out', stdout), parentUuid: 'command' },
    user('err', stderr),
    user('blank', empty),
    { ...user('compact', compact), repeatsCompactSummary: true },
    { ...user('pasted', pasted), promptSource: 'sdk' },
    { ...user('pasted-tag-only', stdout), promptSource: 'sdk' },
    user('older-paste', pasted)
  ]
  const result = await new Promise<{ data?: unknown; error?: string }>(resolve => {
    void handle({ action: 'read', cwd: 'C:/p', sessionId: 's' }, resolve, async () => ({
      getSessionMessages: async () => records.map(({ uuid, type, message }) => ({ uuid, type, message,
        ...(['out', 'err', 'blank', 'compact'].includes(uuid) ? { isCompletedLocalCommand: true } : {}) })),
      importSessionToStore: async (_id: string, store: { append: (key: object, batch: unknown[]) => Promise<void> }) => {
        await store.append({}, records)
      }
    }) as any)
  })
  assert.equal(result.error, undefined)
  const messages = mapClaudeMessages(result.data as unknown[], 'a')
  assert.deepEqual(messages.map(m => [m.id, m.role, m.text]), [
    ['command', 'user', '/model'],
    ['out', 'lead', 'Usage: /config key=value'],
    ['err', 'lead', 'Command failed'],
    ['pasted', 'user', pasted],
    ['pasted-tag-only', 'user', stdout],
    ['older-paste', 'user', pasted]
  ])
  assert.deepEqual(messages[1].sourceIds, ['out', 'command:local-command'])
  assert.deepEqual(mergeTranscript(messages, [{ ...messages[1], id: 'command:local-command', sourceIds: undefined }]), messages)
})

test('live: keeps the command and pasted input echoes and renders only nonempty command results', { timeout: 2000 }, async () => {
  const child = new FakeChild()
  const spawn: SpawnCli = () => child as unknown as ChildProcessWithoutNullStreams
  const session = await new ClaudeAdapter(spawn).open({ acc: { id: 'a', provider: 'claude', name: 't', home: 'C:\\h' }, cwd: 'C:\\p', role: 'lead', instructions: '' })
  const emit = (message: unknown) => child.emitMessage(message)
  const replay = (uuid: string, content: string, command?: string) => emit({
    ...user(uuid, content), isReplay: true, parent_tool_use_id: null,
    ...(command ? { local_command_run: { command, args: '' } } : {})
  })
  try {
    emit({ type: 'system', subtype: 'init', capabilities: ['msg_lifecycle_v1'] })
    const shown: [string, string, string][] = []
    for (const item of [
      { id: 'compact', prompt: '/compact', output: compact, command: 'compact' },
      { id: 'out', prompt: '/config', output: stdout, command: 'config' },
      { id: 'err', prompt: '/example', output: stderr, command: 'example' },
      { id: 'blank', prompt: '/empty', output: empty, command: 'empty' },
      { id: 'pasted', prompt: pasted },
      { id: 'pasted-tag-only', prompt: stdout }
    ]) {
      const events: AiEvent[] = []
      const done = (async () => { for await (const event of session.send(item.prompt, { userMessageId: item.id })) events.push(event) })()
      await tick()
      if (item.command === 'compact') emit({ type: 'system', subtype: 'compact_boundary' })
      if (item.output) replay(`${item.id}-result`, item.output, item.command)
      replay(item.id, item.prompt)
      // A real replay settles the send even before a result supplies its UUID.
      if (item.command) emit({ type: 'result', local_command: item.command, user_message_uuid: item.id, result: item.output })
      else emit({ type: 'command_lifecycle', command_uuid: 'official-turn', state: 'completed', idle: true })
      await done
      for (const e of events) if (e.t === 'user' || e.t === 'reply') shown.push([e.id, e.t, e.text])
      if (item.command === 'compact') assert.ok(events.some(e => e.t === 'notice' && e.kind === 'compact_boundary'))
      assert.ok(events.some(e => e.t === 'done'))
    }
    assert.deepEqual(shown, [
      ['compact', 'user', '/compact'],
      ['out', 'user', '/config'],
      ['out-result', 'reply', 'Usage: /config key=value'],
      ['err', 'user', '/example'],
      ['err-result', 'reply', 'Command failed'],
      ['blank', 'user', '/empty'],
      ['pasted', 'user', pasted],
      ['pasted-tag-only', 'user', stdout]
    ])
  } finally { child.exit() }
})

test('history: the model pick recorded by the CLI shows only its result, a typed /model stays', () => {
  const pick = { type: 'user', uuid: 'm', noCommandRan: true, message: { role: 'user', content: '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args>opus</command-args>' } }
  const result = { type: 'user', uuid: 'o', parentUuid: 'm', message: { role: 'user', content: '<local-command-stdout>Set model to `opus (claude-opus-5-6)`</local-command-stdout>' } }
  const exported = [{ type: 'user', uuid: 'm', message: pick.message }, { type: 'user', uuid: 'o', message: result.message }]
  const shown = mapClaudeMessages(withLocalCommands(exported, [pick, result]), 'a')
  assert.deepEqual(shown.map(m => [m.role, m.text]), [['lead', 'Set model to `opus (claude-opus-5-6)`']])
  const typed = mapClaudeMessages(withLocalCommands(exported, [{ ...pick, noCommandRan: undefined }, result]), 'a')
  assert.deepEqual(typed.map(m => m.role), ['user', 'lead'])
})
