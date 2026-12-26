import { useCallback, useEffect, useState } from 'react'
import type { McpAction, McpAdd, McpScreen, McpServer } from '@shared/ipc-types'
import { api, errText } from '../api'
import { mcpStatusLabel } from './McpSettings'
import { McpServerForm } from './McpServerForm'
import './McpPanel.css'

import { orderMcpAccounts, type Account } from '../mcpAccounts'
export function McpPanel({ projectId, provider, accountId, manageServers = true }: { projectId?: string; provider?: string; accountId?: string; manageServers?: boolean }) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [error, setError] = useState('')
  useEffect(() => { let alive = true; void api.invoke('accounts.list').then(rows => { if (alive) setAccounts(rows.filter(r => r.installed).map(r => r.account)) }).catch(e => { if (alive) setError(errText(e)) }); return () => { alive = false } }, [])
  return <div className="mcp-panel">{error && <p role="alert">{error}</p>}{orderMcpAccounts(accounts, accountId, provider).map(account => <details className="mcp-account" key={account.id} open>
    <summary>{account.name} · {account.provider === 'claude' ? 'Claude' : 'Codex'}</summary>
    <McpAccount key={projectId} account={account} projectId={projectId} manageServers={manageServers} />
  </details>)}</div>
}
function McpAccount({ account, projectId, manageServers }: { account: Account; projectId?: string; manageServers: boolean }) {
  const [screen, setScreen] = useState<McpScreen | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [form, setForm] = useState<McpServer | 'add' | null>(null)
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try { setScreen(await api.invoke('mcp.status', account.id, projectId)) }
    catch (e) { setError(errText(e)) }
    finally { setLoading(false) }
  }, [account.id, projectId])
  useEffect(() => { void load() }, [load])
  const run = async (action: McpAction, name: string, value?: boolean | McpAdd) => {
    setBusy(true); setError(''); setMessage(action === 'login' ? '브라우저에서 인증을 완료하는 중…' : '')
    try {
      const result = await api.invoke('mcp.action', account.id, projectId, action, name, value)
      setScreen(result)
      if (!result.actions.includes(action)) { setForm(null); return }
      if (action === 'add' || action === 'save' || action === 'uninstall') setForm(null)
      if (action === 'remove' || action === 'uninstall') setSelected(null)
      if (account.provider === 'claude' && action === 'add') setMessage(`${name} 서버를 ${(value as McpAdd)?.scope ?? ''} 설정에 추가했습니다. 새 세션부터 사용할 수 있습니다.`)
      if (account.provider === 'claude' && action === 'remove') setMessage(`${name} 서버를 제거했습니다. 실행 중인 세션에는 다시 시작할 때까지 남습니다.`)
    } catch (e) { setError(errText(e)); throw e }
    finally { if (action === 'login') setMessage(''); setBusy(false) }
  }
  const act = (action: McpAction, name: string, value?: boolean | McpAdd) => { void run(action, name, value).catch(() => undefined) }
  const has = (a: McpAction) => screen?.actions.includes(a)
  const claude = account.provider === 'claude'
  const filtered = screen?.servers.filter(s => s.name.toLowerCase().includes(filter.toLowerCase())) ?? []
  const groups = new Map<string, McpServer[]>()
  for (const server of filtered) { const group = claude ? server.scope ?? 'other' : server.plugin ? '플러그인에서 제공' : '서버'; groups.set(group, [...groups.get(group) ?? [], server]) }
  const blocked = busy || loading
  return <div className="mcp-account-body" aria-busy={blocked}>
    <div className="mcp-toolbar">
      {!!screen?.servers.length && !form && <input className="mcp-filter" aria-label="서버 검색" placeholder="서버 검색" value={filter} onChange={e => setFilter(e.target.value)} />}
      <button disabled={blocked} onClick={() => void load()}>새로 고침</button>
      {!form && (has('add') || (!claude && has('save'))) && !!screen?.transports.length && <button disabled={blocked} onClick={() => setForm('add')}>서버 추가</button>}
    </div>
    {error && <p role="alert" className="error-text">{error}</p>}{message && <p role="status" className="muted">{message}</p>}
    {!screen && loading && <p className="muted">MCP 확인 중…</p>}
    {form && screen ? <McpServerForm key={form === 'add' ? 'add' : form.name} provider={account.provider} screen={screen} server={form === 'add' ? undefined : form} busy={blocked} onCancel={() => setForm(null)} onSave={async value => { await run(!claude && has('save') ? 'save' : 'add', value.name, value) }} onUninstall={form !== 'add' && has('uninstall') ? () => act('uninstall', form.name) : undefined} /> : <>
      {screen && !filtered.length && <p className="muted">{filter ? '일치하는 서버가 없습니다.' : '설정된 MCP 서버가 없습니다.'}</p>}
      {[...groups].map(([group, servers]) => <section className="mcp-group" key={group}>
        {group && <h4>{group}</h4>}
        {servers.map(server => {
          const expanded = selected === server.name
          const disabled = server.enabled === false || server.status === 'disabled'
          const needsAuth = !disabled && (server.status === 'needs-auth' || server.status === 'authenticationRequired' || server.auth === 'notLoggedIn')
          const status = disabled ? 'disabled' : needsAuth ? 'needs-auth' : server.status
          const editable = !!server.config && server.editable !== false && !server.plugin
          const remoteClaude = claude && ['http', 'sse', 'claudeai-proxy'].includes(String(server.config?.type))
          const login = has('login') && needsAuth
          const logout = has('logout') && !disabled && ((remoteClaude && server.status === 'connected') || (!claude && editable && server.auth === 'oAuth' && !needsAuth))
          return <div className="mcp-server" key={server.name}>
            <div className="mcp-row">
              <button className="mcp-row-name" aria-expanded={expanded} onClick={() => setSelected(expanded ? null : server.name)}>
                <span aria-hidden="true">{expanded ? '⌄' : '›'}</span>
                <span className="mcp-name">{server.name}</span>
                <span className={`mcp-state ${status === 'connected' || status === 'ready' ? 'ok' : status === 'failed' || needsAuth ? 'warn' : ''}`}>{mcpStatusLabel(status)}</span>
              </button>
              {!claude && <div className="mcp-row-actions">
                {login && <button disabled={blocked} onClick={() => act('login', server.name)}>인증</button>}
                {manageServers && editable && has('save') && <button aria-label={`${server.name} 설정`} disabled={blocked} onClick={() => setForm(server)}>설정</button>}
                {manageServers && has('toggle') && !server.plugin && <input type="checkbox" role="switch" aria-label={`${server.name} 활성화`} checked={!disabled} disabled={blocked} onChange={e => act('toggle', server.name, e.target.checked)} />}
              </div>}
            </div>
            {expanded && <div className="mcp-detail">
              {server.error && <p className="error-text">{server.error}</p>}
              <p className="muted small-text">도구 {server.tools.length}개</p>
              {!!server.tools.length && <ul>{server.tools.map(t => <li key={t}>{t}</li>)}</ul>}
              <div className="mcp-detail-actions">
                {claude && login && <button disabled={blocked} onClick={() => act('login', server.name)}>인증</button>}
                {(claude || !manageServers) && has('reconnect') && !disabled && <button disabled={blocked} onClick={() => act('reconnect', server.name)}>다시 연결</button>}
                {claude && manageServers && has('toggle') && <button disabled={blocked} onClick={() => act('toggle', server.name, disabled)}>{disabled ? '활성화' : '비활성화'}</button>}
                {logout && <button disabled={blocked} onClick={() => act('logout', server.name)}>인증 지우기</button>}
                {claude && has('remove') && screen?.scopes.includes(server.scope ?? '') && <button className="danger" disabled={blocked} onClick={() => act('remove', server.name)}>제거</button>}
                {!claude && !manageServers && editable && has('uninstall') && <button className="danger" disabled={blocked} onClick={() => act('uninstall', server.name)}>제거</button>}
              </div>
            </div>}
          </div>
        })}
      </section>)}
      {claude && <a className="mcp-learn" href="https://code.claude.com/docs/en/mcp" target="_blank" rel="noreferrer">MCP 자세히 알아보기 ↗</a>}
    </>}
  </div>
}
