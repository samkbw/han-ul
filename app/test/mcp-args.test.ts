import './helpers/i18n'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { claudeMcpArgs, claudePluginDir, codexMcpArgs, clearPluginDirs } from '../src/main/adapters/mcpArgs'

// clearPluginDirs uses rmSync; keep the base on an ASCII temp path (rmSync recursive crashes Node on this non-ASCII repo path).
const tmp = () => mkdtempSync(path.join(tmpdir(), 'hanul-mcpargs-'))

test('claude MCP args use a plugin dir holding only the given servers, same content same dir', () => {
  const base = tmp()
  try {
    assert.deepEqual(claudeMcpArgs(undefined, base), [])
    assert.deepEqual(claudeMcpArgs([], base), [])
    const servers = [{ name: 'hanul', url: 'http://127.0.0.1:1/x' }] as any
    const args = claudeMcpArgs(servers, base)
    assert.equal(args[0], '--plugin-dir')
    assert.equal(args[1], claudePluginDir(servers, base))
    assert.deepEqual(JSON.parse(readFileSync(path.join(args[1], '.mcp.json'), 'utf8')), { mcpServers: { hanul: { type: 'http', url: 'http://127.0.0.1:1/x' } } })
    assert.equal(JSON.parse(readFileSync(path.join(args[1], '.claude-plugin', 'plugin.json'), 'utf8')).name, 'hanul')
    assert.notEqual(claudePluginDir([{ name: 'other', command: 'x', args: [] }] as any, base), args[1])
    clearPluginDirs(base)
    assert.equal(existsSync(path.join(base, 'mcp-plugins')), false)
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('codex MCP args become -c mcp_servers.<name>= inline tables', () => {
  assert.deepEqual(codexMcpArgs(undefined), [])
  assert.deepEqual(codexMcpArgs([{ name: 'hanul', url: 'http://h/x' }] as any), ['-c', 'mcp_servers.hanul={"url"="http://h/x"}'])
})
