// 계정 카드의 로그인 정보: 공식 상태 명령의 결과를 쉬운 말로 바꾼다. 토큰·키 같은 비밀값은 버리거나 가린다.
import { t } from '../../shared/i18n'
import { homedir } from 'node:os'
import path from 'node:path'
import type { Account } from '../adapters/types'
import type { LoginInfo } from '../../shared/ipc-types'

/** 기본 계정: 이 PC의 원래 설정 폴더(~/.claude, ~/.codex)를 쓰는 계정 */
export function isDefaultHome(acc: Pick<Account, 'provider' | 'home'>, home = homedir()): boolean {
  return path.resolve(acc.home).toLowerCase() === path.join(home, `.${acc.provider}`).toLowerCase()
}

const SECRET_KEY = /token|secret|password|credential|api[_-]?key|session[_-]?key|cookie/i
/** 비밀값처럼 보이는 글자(sk-…, 긴 무작위 문자열, JWT)를 가린다 */
export function maskSecret(text: string): string {
  return text
    .replace(/\b(sk|rk|pk)-[A-Za-z0-9_*-]{3,}/g, '$1-••••')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)?/g, '••••')
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}\b/g, '••••')
}
const clean = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? maskSecret(value.trim()) : undefined

const claudeMethod = (method: string): string => {
  switch (method) {
    case 'claude.ai': return t('main:loginSubscription')
    case 'console': return t('main:loginConsole')
    case 'api_key': case 'apiKey': return t('main:loginApiKey')
    case 'oauth_token': return t('main:loginToken')
    default: return method
  }
}

/** `claude auth status --json` 결과 */
export function parseClaudeStatus(output: string, checkedAt = Date.now()): LoginInfo {
  let data: Record<string, unknown>
  try { data = JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1)) } catch {
    return { loggedIn: !/not logged|logged out|loggedIn"\s*:\s*false/i.test(output) && /logged in/i.test(output), note: clean(output.split('\n')[0]), checkedAt }
  }
  for (const key of Object.keys(data)) if (SECRET_KEY.test(key)) delete data[key]
  const method = clean(data.authMethod)
  const provider = clean(data.apiProvider)
  const plan = clean(data.subscriptionType) ?? clean(data.planTier)
  return {
    loggedIn: data.loggedIn === true,
    email: clean(data.email),
    plan: plan ? plan.replace(/^claude\s+/i, '').replace(/^./, c => c.toUpperCase()) : undefined,
    method: method ? claudeMethod(method) : provider && provider !== 'firstParty' ? provider : undefined,
    subscription: method === 'claude.ai',
    org: clean(data.orgName),
    checkedAt
  }
}

const CODEX_PLAN: Record<string, string> = { free: 'Free', plus: 'Plus', pro: 'Pro', team: 'Team', business: 'Business', enterprise: 'Enterprise', edu: 'Edu' }
/** `codex login status` 글자 + (있으면) 공식 app-server `account/read` 결과 */
export function parseCodexStatus(output: string, account?: { account?: any } | null, checkedAt = Date.now()): LoginInfo {
  const text = output.trim()
  const loggedIn = /logged in/i.test(text) && !/not logged in/i.test(text)
  const a = account?.account
  const subscription = a?.type === 'chatgpt' || (!['apiKey', 'amazonBedrock', 'gcp'].includes(a?.type) && /chatgpt/i.test(text))
  const method = subscription ? t('main:loginChatgpt') : a?.type === 'apiKey' ? t('main:loginApiKey')
    : a?.type === 'amazonBedrock' ? 'Amazon Bedrock' : a?.type === 'gcp' ? 'Google Cloud'
    : /api key/i.test(text) ? t('main:loginApiKey') : undefined
  const plan = typeof a?.planType === 'string' ? CODEX_PLAN[a.planType] ?? a.planType : undefined
  return { loggedIn, email: clean(a?.email), plan, method, subscription, org: clean(a?.workspaceName), note: loggedIn ? undefined : clean(text.split('\n')[0]), checkedAt }
}
