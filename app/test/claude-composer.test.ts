import './helpers/i18n'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { test } from 'node:test'
import { ClaudeAdapter } from '../src/main/adapters/claude'
import { claudeComposerOptions } from '../src/main/adapters/claudeComposer'
import { withOutputStyles, outputStyleCommands, agentCommands, agentMentionQuery, insertAgentMention, pickCommand } from '../src/renderer/src/commandPalette'
import { claudeMentionAt, formatClaudeFileMention, replaceClaudeMention } from '../src/renderer/src/claudeMentions'

class ComposerChild extends EventEmitter {
  stdout = new PassThrough(); stderr = new PassThrough()
  exitCode: number | null = null; signalCode: string | null = null
  sent: any[] = []
  failure?: string
  init: any = { agents: [{ name: 'runtime-agent', description: 'From Claude', model: 'inherit' }], output_style: 'runtime-style', available_output_styles: ['runtime-style', 'next-style'] }
  current = 'runtime-style'
  stdin = new Writable({ write: (chunk, _encoding, done) => {
    const m = JSON.parse(String(chunk)); this.sent.push(m)
    queueMicrotask(() => {
      if (m.type !== 'control_request') return
      const r = m.request
      if (r.subtype === 'update_settings') this.current = r.settings.outputStyle
      this.stdout.write(JSON.stringify({ type: 'control_response', response: {
        subtype: this.failure && r.subtype !== 'initialize' ? 'error' : 'success', request_id: m.request_id,
        ...(this.failure && r.subtype !== 'initialize' ? { error: this.failure } : { response: r.subtype === 'initialize' ? this.init : { effective: { outputStyle: this.current } } })
      } }) + '\n')
    }); done()
  } })
  kill(): boolean { this.exitCode = 0; this.emit('exit', 0, null); return true }
}
async function open(child: ComposerChild) {
  return new ClaudeAdapter(() => child as unknown as ChildProcessWithoutNullStreams).open({ acc: { id: 'a', provider: 'claude', name: 'Claude', home: 'C:\\not-a-real-account' }, cwd: 'C:\\temp', role: 'lead', instructions: '' })
}

test('composer lists are only runtime values and agent selection inserts the official mention unchanged', () => {
  assert.deepEqual(claudeComposerOptions({}), {})
  const options = claudeComposerOptions({ agents: [{ name: 'plugin:review', description: 'Review' }], output_style: 'Custom', available_output_styles: ['Custom'] })
  assert.deepEqual(options.outputStyles, ['Custom'])
  assert.equal(agentMentionQuery('please @plug'), 'plug')
  const selected = pickCommand(agentCommands(options.agents!)[0])
  assert.deepEqual(selected, { kind: 'insert', text: '@"plugin:review (agent)" ' })
  if (selected.kind === 'insert') assert.equal(insertAgentMention('please @plug', selected.text), 'please @"plugin:review (agent)" ')
  assert.deepEqual(agentCommands([]), [])
})

test('Claude mentions replace the token at the caret and preserve the rest of the draft', () => {
  const draft = 'look at @pat more text'
  const range = claudeMentionAt(draft, 10)!
  assert.equal(range.query, 'pat')
  assert.equal(claudeMentionAt(draft, draft.length), undefined)
  assert.equal(claudeMentionAt('name@example.com', 10), undefined)
  assert.deepEqual(replaceClaudeMention(draft, range, '@src/path.ts'), {
    text: 'look at @src/path.ts more text', cursor: 'look at @src/path.ts '.length,
  })
  assert.equal(replaceClaudeMention(draft, range, '@"scan (agent)"').text, 'look at @"scan (agent)" more text')
})

test('Claude folder mentions browse at the caret while finalized mentions use the official path token', () => {
  assert.equal(formatClaudeFileMention('src/nested/'), '@src/nested/')
  assert.equal(formatClaudeFileMention('docs/new file.md'), '@"docs/new file.md"')
  assert.equal(formatClaudeFileMention('agent-review'), '@"agent-review"')
  assert.equal(formatClaudeFileMention('docs/scan (agent)'), undefined)
  assert.equal(formatClaudeFileMention('docs/file#heading'), undefined)
  const draft = 'inspect @my'
  const range = claudeMentionAt(draft, draft.length)!
  const token = formatClaudeFileMention('my docs/')!
  const browse = replaceClaudeMention(draft, range, token, true)
  const selected = replaceClaudeMention(draft, range, token)
  assert.equal(browse.text, 'inspect @"my docs/" ')
  assert.equal(claudeMentionAt(browse.text, browse.cursor)?.query, 'my docs/')
  assert.equal(claudeMentionAt(selected.text, selected.cursor), undefined)
})

test('style read and write use the same official requests as VS Code, and validate runtime membership', async () => {
  const child = new ComposerChild(), session = await open(child)
  try {
    const options = await session.claudeOptions!()
    assert.deepEqual(options.agents, child.init.agents)
    assert.equal(options.outputStyle, 'runtime-style')
    const selected = pickCommand(agentCommands(options.agents!)[0])
    if (selected.kind === 'insert') {
      const events = session.send(selected.text)[Symbol.asyncIterator](), first = events.next()
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(child.sent.find(m => m.type === 'user').message.content, selected.text)
      child.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '' }) + '\n')
      await first
    }
    assert.equal((await session.claudeOptions!('next-style')).outputStyle, 'next-style')
    assert.deepEqual(child.sent.find(m => m.request?.subtype === 'update_settings').request, { subtype: 'update_settings', source: 'localSettings', settings: { outputStyle: 'next-style' } })
    await assert.rejects(session.claudeOptions!('invented'), /제공하지 않은/)
  } finally { child.kill() }
})

test('missing and unsupported styles disappear without error; operational errors are propagated', async () => {
  for (const failure of [undefined, 'Unknown request: get_settings', 'permission denied']) {
    const child = new ComposerChild()
    if (!failure) child.init = {}
    child.failure = failure
    const session = await open(child)
    try {
      if (failure === 'permission denied') await assert.rejects(session.claudeOptions!(), /permission denied/)
      else { const result = await session.claudeOptions!(); assert.equal(result.outputStyles, undefined); assert.equal(result.outputStyle, undefined) }
    } finally { child.kill() }
  }
})

test('output styles are a runtime-only slash menu action with the official label', () => {
  const runtime = [{ name: 'output-style', source: 'claude-command' as const }, { name: 'other', source: 'claude-command' as const }]
  assert.deepEqual(withOutputStyles(runtime).map(c => c.name), ['other'])
  assert.deepEqual(withOutputStyles(runtime, []).map(c => c.name), ['other'])
  const menu = withOutputStyles(runtime, ['runtime-style', 'next-style'])
  assert.deepEqual(menu[1], { name: 'output-style', source: 'hanul', title: 'Output styles', description: 'Change response formatting style' })
  assert.deepEqual(pickCommand(menu[1]), { kind: 'action', name: 'output-style' })
  assert.deepEqual(outputStyleCommands(['runtime-style', 'next-style']).map(c => c.name), ['runtime-style', 'next-style'])
})
