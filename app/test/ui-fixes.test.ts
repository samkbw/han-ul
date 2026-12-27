import './helpers/i18n'
import './gaps2.test'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { readPermissions, savePermissions, editToml } from '../src/main/accounts/permissions'
import { parse as toml } from 'smol-toml'
import { classifyLink, localLinkPath, markdownFileLinks, formatSize, permissionKind } from '../src/shared/presentation'
import { resolveFile } from '../src/main/projects/paths'
import { PermissionQueue } from '../src/main/permission'
import type { PermissionRequest } from '../src/main/adapters/types'

const request: PermissionRequest = { id: 'test', provider: 'claude', accountId: 'id', accountName: 'Claude 기본 계정', sessionId: 's', canAlwaysAllow: true, kind: 'command', tool: 'Bash', detail: 'npm test', raw: { tool_name: 'Bash', input: { command: 'npm test' } } }
test('popup data keeps account name, Korean kinds, and excludes protected persistent approval', async () => {
  const queue = new PermissionQueue(() => undefined)
  const pending = queue.request(request)
  assert.equal(queue.current()?.accountName, 'Claude 기본 계정')
  assert.equal(queue.current()?.canAlwaysAllow, true)
  assert.equal(permissionKind(request), '명령 실행')
  assert.equal(permissionKind({ ...request, kind: 'file', tool: 'Write' }), '파일 만들기')
  assert.equal(permissionKind({ ...request, kind: 'file', tool: 'Edit' }), '파일 고치기')
  assert.equal(permissionKind({ ...request, kind: 'mcp' }), '외부 도구(MCP) 사용')
  assert.equal(permissionKind({ ...request, kind: 'other' }), '기타')
  queue.answer('test', 'always'); assert.equal(await pending, 'always')
  const protectedRequest = queue.request({ ...request, detail: '~/.claude/settings.json' })
  assert.equal(queue.current()?.canAlwaysAllow, false)
  assert.throws(() => queue.answer('test', 'always'))
  queue.denyAll('test done'); await protectedRequest
})
test('markdown classifies local file links and blocks active schemes', () => {
  assert.equal(localLinkPath('/C:/프로젝트/설치%20파일.exe'), 'C:/프로젝트/설치 파일.exe')
  assert.equal(localLinkPath('C:/프로젝트/설치%20파일.exe'), 'C:/프로젝트/설치 파일.exe')
  assert.equal(localLinkPath('/C:/project/100%.txt'), 'C:/project/100%.txt')
  assert.equal(localLinkPath('//server/share/file.txt'), '//server/share/file.txt')
  assert.equal(localLinkPath('/home/user/file.txt'), '/home/user/file.txt')
  assert.equal(classifyLink('C:%5Cproject%5Chello.txt'), 'local')
  assert.equal(localLinkPath('C:%5Cproject%5Chello.txt'), 'C:\\project\\hello.txt')
  assert.equal(markdownFileLinks('[file](<C:\\project\\.tmp-test\\hello.txt>)'), '[file](<C:/project/.tmp-test/hello.txt>)')
  assert.equal(markdownFileLinks('`[file](<C:\\project\\.tmp-test\\hello.txt>)`'), '`[file](<C:\\project\\.tmp-test\\hello.txt>)`')
  assert.equal(markdownFileLinks('<C:\\project\\.tmp-test\\hello.txt>'), '<C:/project/.tmp-test/hello.txt>')
  for (const link of ['C:\\프로젝트\\hello.txt', 'C:/a.txt', '/tmp/a.txt', '\\\\server\\a.txt', './hello.txt', '../a.txt', 'hello.txt']) assert.equal(classifyLink(link), 'local', link)
  for (const link of ['https://example.com', 'http://localhost:8080']) assert.equal(classifyLink(link), 'web')
  for (const link of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///C:/a', '#anchor', '']) assert.equal(classifyLink(link), 'blocked')
})
test('both Windows Markdown link forms resolve to the same existing file', { skip: process.platform !== 'win32' }, () => {
  const expected = path.resolve('package.json')
  const destination = expected.replaceAll('\\', '/')
  for (const href of [destination, '/' + destination]) {
    const resolved = resolveFile(process.cwd(), localLinkPath(href))
    assert.equal(resolved.absolutePath, expected)
    assert.equal(resolved.outside, false)
    assert.ok(readFileSync(resolved.absolutePath).length)
  }
})
test('storage uses KB, MB, and GB', () => {
  assert.equal(formatSize(1024), '1 KB')
  assert.equal(formatSize(1024 ** 2), '1 MB')
  assert.equal(formatSize(1024 ** 3), '1 GB')
  assert.equal(formatSize(0), '0 KB')
})
test('TOML permission mode changes support native granular policies and returning to the default', () => {
  const text = '# top\n[approval_policy.granular] # policy\nrules = true # keep comment\nsandbox_approval = true\nmcp_elicitations = false\n[other]\nvalue = "keep"\n'
  const changed = editToml(text, 'approval_policy', 'on-request')
  assert.equal(toml(changed).approval_policy, 'on-request')
  assert.equal((toml(changed).other as { value: string }).value, 'keep')
  assert.ok(changed.includes('# top'))
  assert.ok(changed.includes('# policy'))
  assert.ok(changed.includes('# keep comment'))
  assert.equal(toml(editToml(changed, 'approval_policy', '')).approval_policy, undefined)
  assert.equal(toml(editToml('approval_policy = { granular = { rules = true, sandbox_approval = true, mcp_elicitations = false } } # keep\n', 'approval_policy', 'never')).approval_policy, 'never')
})
test('AI settings preserve unrelated JSON/TOML content and backup original only once', async () => {
  const root = path.resolve(__dirname, '../.tmp-test'); mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(path.join(root, 'permission-settings-'))
  try {
    const account = { id: 'test', provider: 'codex' as const, name: '시험', home: path.join(dir, 'codex') }
    mkdirSync(account.home)
    const original = '# original\r\napproval_policy = "untrusted" # keep\r\nsandbox_mode = \'read-only\'\r\nmodel = "gpt-test"\r\n[mcp_servers.test]\r\ncommand = "unchanged"\r\n'
    writeFileSync(path.join(account.home, 'config.toml'), original)
    const userData = path.join(dir, 'data')
    savePermissions(account, 'on-request', 'workspace-write', userData)
    const changed = readFileSync(path.join(account.home, 'config.toml'), 'utf8')
    assert.equal(changed, original.replace('"untrusted"', '"on-request"').replace("'read-only'", '"workspace-write"'))
    assert.equal(readPermissions(account).mode, 'on-request')
    const backup = readdirSync(path.join(userData, 'config-backups'))
    assert.equal(backup.length, 1)
    assert.equal(readFileSync(path.join(userData, 'config-backups', backup[0]), 'utf8'), original)
    savePermissions(account, 'never', 'danger-full-access', userData)
    assert.equal(readdirSync(path.join(userData, 'config-backups')).length, 1)
    const claude = { ...account, provider: 'claude' as const, home: path.join(dir, 'claude') }; mkdirSync(claude.home)
    const json = '{\n  // preserve\n  "env": {"KEEP":"yes"},\n  "permissions": {"deny": ["Bash(rm *)"], "defaultMode": "default"}\n}\n'
    writeFileSync(path.join(claude.home, 'settings.json'), json)
    savePermissions(claude, 'acceptEdits', '', userData)
    assert.equal(readFileSync(path.join(claude.home, 'settings.json'), 'utf8'), json.replace('"default"', '"acceptEdits"'))
  } finally { await rm(dir, { recursive: true, force: true }) }
})

import { contextLabel } from '../src/shared/presentation'

test('context indicators retain zero and format Codex official token units', () => {
  assert.deepEqual(contextLabel('codex', { usedTokens: 18432, maxTokens: 200000 }), { label: '9% 사용', title: '사용 18k / 최대 200k 토큰 · 91% 남음' })
  assert.deepEqual(contextLabel('codex', { usedTokens: 210000, maxTokens: 200000 }), { label: '100% 사용', title: '사용 210k / 최대 200k 토큰 · 0% 남음' })
  assert.equal(contextLabel('codex', { usedTokens: 0, maxTokens: 200000 }).label, '0% 사용')
  assert.equal(contextLabel('claude', { usedTokens: 0, maxTokens: 200000 }).label, '컨텍스트 0%')
  const component = readFileSync(path.join(import.meta.dirname, '../src/renderer/src/components/ContextIndicator.tsx'), 'utf8')
  assert.match(component, /if \(!detail\) return <span/)
  assert.match(component, /detail\.categories\.map/)
  assert.match(component, /category\.name/)
  assert.match(component, /category\.tokens/)
  const panel = readFileSync(path.join(import.meta.dirname, '../src/renderer/src/components/ChatPanel.tsx'), 'utf8')
  assert.match(panel, /snapshot\.context && <ContextIndicator/)
})
