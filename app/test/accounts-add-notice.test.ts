import './helpers/i18n'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { t } from '../src/shared/i18n'
import { parseClaudeStatus, parseCodexStatus } from '../src/main/accounts/loginInfo'

const source = readFileSync(new URL('../src/renderer/src/components/AccountsSettings.tsx', import.meta.url), 'utf8')

test('계정 추가 안내는 공식 로그인 정보의 구독 방식만 대상으로 한다', () => {
  const claude = parseClaudeStatus('{"loggedIn":true,"authMethod":"claude.ai"}')
  const codex = parseCodexStatus('Logged in using ChatGPT', { account: { type: 'chatgpt' } })
  assert.deepEqual([claude.subscription, codex.subscription], [true, true])
  assert.equal(claude.method, t('main:loginSubscription'))
  assert.equal(codex.method, t('main:loginChatgpt'))
  assert.deepEqual([claude.method, codex.method], ['구독 로그인(claude.ai)', 'ChatGPT 구독 로그인'])
  assert.notEqual(parseClaudeStatus('{"loggedIn":true,"authMethod":"api_key"}').subscription, true)
  assert.notEqual(parseClaudeStatus('{"loggedIn":true,"authMethod":"console"}').subscription, true)
  assert.notEqual(parseCodexStatus('Logged in using an API key', { account: { type: 'apiKey' } }).subscription, true)
  assert.match(source, /row\.account\.provider === provider && row\.installed/)
  assert.match(source, /api\.invoke\('accounts\.loginInfo', row\.account\.id, true\)/)
  assert.match(source, /if \(!info\.loggedIn \|\| !info\.subscription\) continue/)
})

test('공용 확인 창에서 취소하면 계정을 추가하지 않고, 추가하면 기존 경로를 실행한다', () => {
  const add = source.slice(source.indexOf('const addAccount ='), source.indexOf('const leaveRules ='))
  assert.match(add, /await confirmDialog\(/)
  assert.match(add, /title: t\('settings:addAccount', \{ name \}\)/)
  assert.equal(t('settings:addAccount', { name: 'Claude' }), 'Claude 계정 추가')
  assert.match(add, /message: t\('settings:addAccountNotice', \{ name \}\)/)
  assert.equal(t('settings:addAccountNotice', { name: 'Claude' }), '이미 Claude 구독 계정이 있습니다. 같은 회사 구독 계정을 번갈아 쓰는 것은 약관 위반이 될 수 있으며, 계정 정지 등 책임은 사용자에게 있습니다. (API 키로 로그인할 계정이면 해당하지 않습니다.)')
  assert.match(add, /cancelLabel: t\('common:cancel'\), confirmLabel: t\('settings:add'\)/)
  assert.deepEqual([t('common:cancel'), t('settings:add')], ['취소', '추가'])
  assert.match(add, /if \(!confirmed\) return\s+break\s+\}[\s\S]*await api\.invoke\('accounts\.add', provider, alias\); setNewAlias\(''\); await refresh\(\)/)
  assert.match(add, /약관 안내 표시/)
  assert.match(add, /약관 안내 \$\{confirmed \? '추가' : '취소'\}/)
  assert.match(source, /onClick=\{\(\) => void addAccount\(provider\)\}/)
})
