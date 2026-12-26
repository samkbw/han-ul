// 가짜 `codex` 실행 파일: `codex exec --json` 공식 이벤트 모양(임시 CODEX_HOME 시험으로 확인한 것)을 낸다.
// FAKE_CODEX_LOG: 받은 인자·stdin을 한 줄 JSON으로 덧붙여 적는다. FAKE_CODEX_MODE: ok | hang | fail | linger
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
let input = ''
process.stdin.on('data', d => { input += d })
process.stdin.on('end', () => {
  if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ args, input, pid: process.pid }) + '\n')
  const emit = v => process.stdout.write(JSON.stringify(v) + '\n')
  const resume = args[1] === 'resume' ? args[2] : undefined
  emit({ type: 'thread.started', thread_id: resume ?? '01fake00-0000-7000-8000-000000000001' })
  emit({ type: 'turn.started' })
  const mode = process.env.FAKE_CODEX_MODE ?? 'ok'
  if (mode === 'hang') { emit({ type: 'item.started', item: { id: 'item_0', type: 'command_execution', command: 'sleep', aggregated_output: '', exit_code: null, status: 'in_progress' } }); setInterval(() => {}, 1000); return }
  if (mode === 'fail') { emit({ type: 'error', message: 'Reconnecting... 1/5' }); emit({ type: 'turn.failed', error: { message: 'unexpected status 401 Unauthorized' } }); process.exit(1) }
  emit({ type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: 'thinking' } })
  emit({ type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: 'ls', aggregated_output: '', exit_code: null, status: 'in_progress' } })
  emit({ type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'ls', aggregated_output: 'a', exit_code: 0, status: 'completed' } })
  emit({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: 'note.txt', kind: 'add' }, { path: 'old.txt', kind: 'update' }], status: 'completed' } })
  emit({ type: 'item.completed', item: { id: 'item_3', type: 'mcp_tool_call', server: 'hanul', tool: 'ask_lead', arguments: {}, status: 'failed' } })
  emit({ type: 'item.completed', item: { id: 'item_4', type: 'error', message: 'model warning' } })
  emit({ type: 'item.completed', item: { id: 'item_5', type: 'agent_message', text: resume ? 'resumed' : 'finished' } })
  emit({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 } })
  if (mode === 'linger') {
    emit({ type: 'turn.failed', error: { message: 'late duplicate terminal event' } })
    setInterval(() => {}, 1000)
  }
})
