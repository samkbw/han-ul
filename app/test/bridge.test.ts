import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Bridge } from '../src/main/bridge'
import { BASE_INSTRUCTIONS, SOLO_BASE_INSTRUCTIONS, WORKER_INSTRUCTIONS } from '../src/main/conversation/instructions'

test('result tools use each MCP endpoint and return its actual result', async () => {
  const bridge = new Bridge()
  try {
    for (const [role, projectId] of [['lead', 'lead-project'], ['worker', 'worker-project']] as const) {
      const endpoint = await bridge.endpoint(role, (name, args) => {
        if (args.path === 'missing.md') throw new Error('파일을 찾을 수 없습니다.')
        return { name, args, projectId, tabId: `${projectId}-tab` }
      })
      assert.ok('url' in endpoint)
      const rpc = async (method: string, params?: unknown) => {
        const response = await fetch(endpoint.url, { method: 'POST', body: JSON.stringify({ id: 1, method, params }) })
        assert.equal(response.status, 200)
        const body = await response.json() as { result: { tools: { name: string }[]; content: { text: string }[]; isError?: boolean } }
        return body.result
      }
      const { tools } = await rpc('tools/list')
      for (const [name, args] of [['open_url', { url: 'C:/한울 결과/index.html' }], ['open_preview', { path: '결과.md' }]] as const) {
        assert.ok(tools.some((tool: { name: string }) => tool.name === name))
        const response = await rpc('tools/call', { name, arguments: args })
        assert.deepEqual(JSON.parse(response.content[0].text), { name, args, projectId, tabId: `${projectId}-tab` })
      }
      const failure = await rpc('tools/call', { name: 'open_preview', arguments: { path: 'missing.md' } })
      assert.equal(failure.isError, true)
      assert.match(failure.content[0].text, /파일을 찾을 수 없습니다/)
    }
  } finally { await bridge.close() }
})

test('team lead, solo lead, and worker instructions prioritize Han-ul result views', () => {
  for (const instructions of [BASE_INSTRUCTIONS, SOLO_BASE_INSTRUCTIONS, WORKER_INSTRUCTIONS]) {
    assert.match(instructions, /Han-ul browser \(open_url\) and Preview \(open_preview\) first/)
    assert.match(instructions, /external browser only when requested or when Han-ul cannot open the content/)
  }
})
