import { t } from '../../../shared/i18n'
import { useCallback, useEffect, useState } from 'react'
import type { McpAction, McpAdd, McpScreen, McpServer } from '@shared/ipc-types'
import { api, errText } from '../api'
import { mcpStatusLabel } from './McpSettings'
import { McpServerForm } from './McpServerForm'
import './McpPanel.css'

import { orderMcpAccounts, type Account } from '../mcpAccounts'
export function McpPanel({ projectId, provider, accountId, manageServers = true, onPlugins }: { projectId?: string; provider?: string; accountId?: string; manageServers?: boolean; onPlugins: () => void }) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [error, setError] = useState('')
  useEffect(() => { let alive = true; void api.invoke('accounts.list').then(rows => { if (alive) setAccounts(rows.filter(r => r.installed).map(r => r.account)) }).catch(e => { if (alive) setError(errText(e)) }); return () => { alive = false } }, [])
  return <div className="mcp-panel">{error && <p role="alert">{error}</p>}{orderMcpAccounts(accounts, accountId, provider).map(account => <details className="mcp-account" key={account.id} open>
    <summary>{account.name} · {account.provider === 'claude' ? 'Claude' : 'Codex'}</summary>
    <McpAccount key={projectId} account={account} projectId={projectId} manageServers={manageServers} onPlugins={onPlugins} />
  </details>)}</div>
}
function McpAccount({ account, projectId, manageServers, onPlugins }: { account: Account; projectId?: string; manageServers: boolean; onPlugins: () => void }) {
  const [screen, setScreen] = useState<McpScreen | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [form, setForm] = useState<McpServer | 'add' | null>(null)
  const load = useCallback(async (initial = false) => {
    setLoading(true); setError('')
    try {
      if (initial) {
        const cached = await api.invoke('mcp.cached', account.id, projectId)
        if (cached) setScreen(cached)
      }
      setScreen(await api.invoke('mcp.status', account.id, projectId))
    }
    catch (e) { setError(errText(e)) }
    finally { setLoading(false) }
  }, [account.id, projectId])
  useEffect(() => { void load(true) }, [load])
  const run = async (action: McpAction, name: string, value?: boolean | McpAdd) => {
    setBusy(true); setError(''); setMessage(action === 'login' ? t('settings:authenticating') : '')
    try {
      const result = await api.invoke('mcp.action', account.id, projectId, action, name, value)
      setScreen(result)
      if (!result.actions.includes(action)) { setForm(null); return }
      if (action === 'add' || action === 'save' || action === 'uninstall') setForm(null)
      if (action === 'remove' || action === 'uninstall') setSelected(null)
      if (account.provider === 'claude' && action === 'add') setMessage(t('settings:serverAdded', { name, scope: (value as McpAdd)?.scope ?? '' }))
      if (account.provider === 'claude' && action === 'remove') setMessage(t('settings:serverRemoved', { name }))
    } catch (e) { setError(errText(e)); throw e }
    finally { if (action === 'login') setMessage(''); setBusy(false) }
  }
  const act = (action: McpAction, name: string, value?: boolean | McpAdd) => { void run(action, name, value).catch(() => undefined) }
  const has = (a: McpAction) => screen?.actions.includes(a)
  const claude = account.provider === 'claude'
  const filtered = screen?.servers.filter(s => s.name.toLowerCase().includes(filter.toLowerCase())) ?? []
  const groups = new Map<string, McpServer[]>()
  for (const server of filtered) { const group = server.fromPlugin ? 'plugin' : claude ? server.scope ?? 'other' : 'server'; groups.set(group, [...groups.get(group) ?? [], server]) }
  const blocked = busy || loading
  return <div className="mcp-account-body" aria-busy={blocked}>
    <div className="mcp-toolbar">
      {!!screen?.servers.length && !form && <input className="mcp-filter" aria-label={t('settings:searchServers')} placeholder={t('settings:searchServers')} value={filter} onChange={e => setFilter(e.target.value)} />}
      <button disabled={blocked} onClick={() => void load()}>{t('settings:refresh')}</button>
      {!form && (has('add') || (!claude && has('save'))) && !!screen?.transports.length && <button disabled={blocked} onClick={() => setForm('add')}>{t('settings:addServer')}</button>}
      {loading && <small className="muted" role="status">{t('settings:checkingMcp')}</small>}
    </div>
    {error && <p role="alert" className="error-text">{error}</p>}{message && <p role="status" className="muted">{message}</p>}
    {form && screen ? <McpServerForm key={form === 'add' ? 'add' : form.name} provider={account.provider} screen={screen} server={form === 'add' ? undefined : form} busy={blocked} onCancel={() => setForm(null)} onSave={async value => { await run(!claude && has('save') ? 'save' : 'add', value.name, value) }} onUninstall={form !== 'add' && has('uninstall') ? () => act('uninstall', form.name) : undefined} /> : <>
      {screen && !filtered.length && <p className="muted">{filter ? t('settings:noMatchingServers') : t('settings:noServers')}</p>}
      {[...groups].map(([group, servers]) => <section className="mcp-group" key={group}>
        {group && <h4>{group === 'plugin' ? t('settings:fromPlugins') : claude ? group : t('settings:servers')}</h4>}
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
                {login && <button disabled={blocked} onClick={() => act('login', server.name)}>{t('settings:authenticate')}</button>}
                {manageServers && editable && has('save') && <button aria-label={t('settings:serverSettings', { name: server.name })} disabled={blocked} onClick={() => setForm(server)}>{t('common:settings')}</button>}
                {manageServers && has('toggle') && !server.plugin && <input type="checkbox" role="switch" aria-label={t('settings:enableServer', { name: server.name })} checked={!disabled} disabled={blocked} onChange={e => act('toggle', server.name, e.target.checked)} />}
              </div>}
            </div>
            {expanded && <div className="mcp-detail">
              {server.error && <p className="error-text">{server.error}</p>}
              <p className="muted small-text">{t('settings:tools', { count: server.tools.length })}</p>
              {!!server.tools.length && <ul>{server.tools.map(t => <li key={t}>{t}</li>)}</ul>}
              <div className="mcp-detail-actions">
                {claude && login && <button disabled={blocked} onClick={() => act('login', server.name)}>{t('settings:authenticate')}</button>}
                {(claude || !manageServers) && has('reconnect') && !disabled && <button disabled={blocked} onClick={() => act('reconnect', server.name)}>{t('settings:reconnect')}</button>}
                {claude && manageServers && has('toggle') && <button disabled={blocked} onClick={() => act('toggle', server.name, disabled)}>{disabled ? t('settings:enable') : t('settings:disable')}</button>}
                {logout && <button disabled={blocked} onClick={() => act('logout', server.name)}>{t('settings:clearAuth')}</button>}
                {claude && has('remove') && screen?.scopes.includes(server.scope ?? '') && <button className="danger" disabled={blocked} onClick={() => act('remove', server.name)}>{t('settings:remove')}</button>}
                {!claude && !manageServers && editable && has('uninstall') && <button className="danger" disabled={blocked} onClick={() => act('uninstall', server.name)}>{t('settings:remove')}</button>}
                {server.fromPlugin && <button onClick={() => { console.info('[MCP] 플러그인 페이지로 이동'); onPlugins() }}>{t('settings:manageInPlugins')}</button>}
              </div>
            </div>}
          </div>
        })}
      </section>)}
      {claude && <a className="mcp-learn" href="https://code.claude.com/docs/en/mcp" target="_blank" rel="noreferrer">{t('settings:learnMcp')}</a>}
    </>}
  </div>
}
