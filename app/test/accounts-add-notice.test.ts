import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseClaudeStatus, parseCodexStatus } from '../src/main/accounts/loginInfo'

const source = readFileSync(new URL('../src/renderer/src/components/AccountsSettings.tsx', import.meta.url), 'utf8')

test('계정 추가 안내는 공식 로그인 정보의 구독 방식만 대상으로 한다', () => {
  const claude = parseClaudeStatus('{"loggedIn":true,"authMethod":"claude.ai"}')
  const codex = parseCodexStatus('Logged in using ChatGPT', { account: { type: 'chatgpt' } })
  assert.match(source, new RegExp(`provider === 'claude' \\? '${claude.method?.replace(/[().]/g, '\\$&')}' : '${codex.method}'`))
  assert.notEqual(parseClaudeStatus('{"loggedIn":true,"authMethod":"api_key"}').method, claude.method)
  assert.notEqual(parseClaudeStatus('{"loggedIn":true,"authMethod":"console"}').method, claude.method)
  assert.notEqual(parseCodexStatus('Logged in using an API key', { account: { type: 'apiKey' } }).method, codex.method)
  assert.match(source, /row\.account\.provider === provider && row\.installed/)
  assert.match(source, /api\.invoke\('accounts\.loginInfo', row\.account\.id, true\)/)
  assert.match(source, /if \(!info\.loggedIn \|\| info\.method !== method\) continue/)
})

test('공용 확인 창에서 취소하면 계정을 추가하지 않고, 추가하면 기존 경로를 실행한다', () => {
  const add = source.slice(source.indexOf('const addAccount ='), source.indexOf('const leaveRules ='))
  assert.match(add, /await confirmDialog\(/)
  assert.ok(add.includes('이미 ${name} 구독 계정이 있습니다. 같은 회사 구독 계정을 번갈아 쓰는 것은 약관 위반이 될 수 있으며, 계정 정지 등 책임은 사용자에게 있습니다. (API 키로 로그인할 계정이면 해당하지 않습니다.)'))
  assert.match(add, /cancelLabel: '취소', confirmLabel: '추가'/)
  assert.match(add, /if \(!confirmed\) return\s+break\s+\}[\s\S]*await api\.invoke\('accounts\.add', provider, alias\); setNewAlias\(''\); await refresh\(\)/)
  assert.match(add, /약관 안내 표시/)
  assert.match(add, /약관 안내 \$\{confirmed \? '추가' : '취소'\}/)
  assert.match(source, /onClick=\{\(\) => void addAccount\(provider\)\}/)
})
