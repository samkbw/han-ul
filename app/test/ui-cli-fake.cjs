const { createInterface } = require('node:readline')
const { randomUUID } = require('node:crypto')
const emit = value => process.stdout.write(JSON.stringify(value) + '\n')
if (process.argv.includes('--version')) { console.log('0.0.0 (UI fixture)'); process.exit(0) }
if (process.argv.includes('auth') || process.argv.includes('login')) { emit({ loggedIn: false }); process.exit(0) }
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  if (m.type === 'control_request') {
    emit({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', response: { models: [], commands: [], account: {}, claude_code_version: 'ui-fixture' } } })
    return
  }
  if (m.id === undefined) return
  const result = m.method === 'account/read' ? { account: null }
    : m.method === 'thread/list' || m.method === 'model/list' || m.method === 'skills/list' ? { data: [], nextCursor: null }
    : m.method === 'thread/start' ? { thread: { id: randomUUID() } }
    : m.method === 'config/read' ? { config: {} } : {}
  emit({ id: m.id, result })
})
