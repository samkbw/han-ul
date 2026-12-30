import './helpers/i18n'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { t } from '../src/shared/i18n'
import { orderMcpAccounts } from '../src/renderer/src/mcpAccounts'
import { opensMcpSettings } from '../src/renderer/src/commandPalette'

test('panel orders the current account then its provider and both providers without changing Settings controls', async () => {
  const accounts = [{ id: 'c1', provider: 'claude', name: 'one' }, { id: 'x', provider: 'codex', name: 'two' }, { id: 'c2', provider: 'claude', name: 'three' }]
  assert.deepEqual(orderMcpAccounts(accounts, 'c2').map(a => a.id), ['c2', 'c1', 'x'])
  assert.deepEqual(orderMcpAccounts(accounts, 'x').map(a => a.id), ['x', 'c1', 'c2'])
  for (const provider of ['claude', 'codex']) assert.equal(opensMcpSettings('/mcp', provider), true)
  const settings = readFileSync(new URL('../src/renderer/src/components/McpSettings.tsx', import.meta.url), 'utf8')
  assert.equal(settings.includes("has('toggle')"), false)
  assert.ok(settings.includes('manageServers={false}'))
  const chat = readFileSync(new URL('../src/renderer/src/components/ChatPanel.tsx', import.meta.url), 'utf8')
  assert.ok(chat.indexOf('opensMcpSettings(input, commandProvider)') < chat.indexOf("api.invoke('chat.send'"))
  assert.ok(chat.includes('<McpPanel'))
  assert.ok(chat.includes('className="mcp-dialog"'))
  assert.ok(chat.includes("event.key === 'Escape'"))
})

test('settings groups pages and opens MCP under connections', () => {
 const source = readFileSync(new URL('../src/renderer/src/components/AccountsSettings.tsx', import.meta.url), 'utf8')
 const groups = [
   ['general', 'display', 'mini', 'schedule', 'shortcuts'],
   ['accounts', 'rules', 'connections', 'plugins']
 ] as const
 for (const group of groups) assert.ok(source.includes(`pages: ['${group.join("', '")}']`))
 assert.deepEqual(groups.flat().map(page => t(`settings:${page}Page`)), ['일반', '화면', '한울 미니', '일정·알림', '단축키', '계정', '규칙·권한', '연결', '플러그인'])
 assert.ok(source.includes("initialSection ?? 'general'"))
 assert.match(source, /page === 'connections' && <McpSettings/)
 assert.match(source, /page === 'connections' && followUp/)
 assert.match(source, /page === 'schedule' && <section className="settings-section"><ScheduleSettingsFields/)
 assert.match(source, /page === 'mini' && <MessengerSettingsFields/)
 assert.match(source, /page === 'display' && <section id="set-fonts"/)
 assert.ok(source.includes('onClick={() => pickPage(name)}'))
 const panel = readFileSync(new URL('../src/renderer/src/components/McpPanel.tsx', import.meta.url), 'utf8')
 assert.equal(panel.match(/manageServers && has\('toggle'\)/g)?.length, 2)
 assert.equal(panel.includes('mcp-changed'), false)
 assert.match(panel, /server\.fromPlugin && <button onClick=.*onPlugins\(\)/)
 assert.match(source, /<McpSettings [^\n]*onPlugins=\{\(\) => pickPage\('plugins'\)\}/)
})
