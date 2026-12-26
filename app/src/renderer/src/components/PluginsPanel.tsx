import { CodexPluginsPanel } from './CodexPluginsPanel'
import { orderMcpAccounts, type Account } from '../mcpAccounts'
import { useEffect, useState } from 'react'
import { api, errText } from '../api'
import { readInstallApproval } from '../../../shared/claudePlugins'
import type { InstallApproval, PluginsScreen, PluginAction } from '../../../shared/claudePlugins'
function ClaudePluginsPanel({ projectId, accountId }: { projectId?: string; accountId?: string }) {
  const [accounts, setAccounts] = useState<{ id: string; name: string }[]>([])
  const [selected, setSelected] = useState(accountId ?? '')
  const [screen, setScreen] = useState<PluginsScreen | null>(null)
  const [tab, setTab] = useState('installed')
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [target, setTarget] = useState(''), [scope, setScope] = useState('')
  const [pending, setPending] = useState<{ request: PluginAction; approval: InstallApproval }>()
  useEffect(() => { let alive = true; void api.invoke('accounts.list').then(rows => { if (!alive) return; const items = rows.filter(r => r.account.provider === 'claude' && (!accountId || r.account.id === accountId)).map(r => r.account); setAccounts(items); setSelected(v => v || items[0]?.id || '') }).catch(e => alive && setError(errText(e))); return () => { alive = false } }, [])
  useEffect(() => { let alive = true; setScreen(null); if (selected) { setBusy(true); void api.invoke('plugins.list', selected, projectId, tab === 'available').then(s => { if (alive) { setScreen(s); setScope(v => s.scopes.includes(v) ? v : s.scopes[0] ?? '') } }).catch(e => alive && setError(errText(e))).finally(() => alive && setBusy(false)) } return () => { alive = false } }, [selected, projectId, tab])
  const act = async (r: PluginAction) => {
    setBusy(true); setError(''); setPending(undefined)
    try {
      await api.invoke('plugins.action', selected, projectId, r)
      setScreen(await api.invoke('plugins.list', selected, projectId, tab === 'available')); setTarget('')
    } catch (e) {
      const message = errText(e)
      const approval = r.action === 'install' && readInstallApproval(message)
      if (approval) setPending({ request: r, approval })
      else setError(message)
    } finally { setBusy(false) }
  }
  const has = (action: string) => screen?.actions.includes(action)
  return <div className="plugins-panel">
    {accounts.length > 1 && <label>Claude 계정 <select disabled={busy} value={selected} onChange={e => { setPending(undefined); setSelected(e.target.value) }}>{accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>}
    <nav className="card-row" aria-label="플러그인 분류">{[['installed', '설치됨'], ['available', '찾아보기'], ['marketplaces', '마켓플레이스']].map(([id, title]) => <button key={id} disabled={busy} aria-pressed={tab === id} onClick={() => { setPending(undefined); setTab(id) }}>{title}</button>)}</nav>
    {busy && <p role="status">읽는 중…</p>}{error && <p role="alert" className="error-text">{error}</p>}
    {pending && <section className="account-card" aria-label="설치 명령 승인">
      <p>{pending.approval.pluginId} 설치를 위해 아래 명령을 이 컴퓨터에서 실행할까요?</p>
      {pending.approval.archiveUrl && <p>명령이 생성한 헤더를 아카이브 주소로 보냅니다. {pending.approval.archiveUrl}</p>}
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{pending.approval.command}</pre>
      <div className="card-row"><button disabled={busy} onClick={() => void act({ ...pending.request, acceptCommand: pending.approval.sha256 })}>명령 실행 승인</button>
        <button onClick={() => setPending(undefined)}>취소</button></div>
    </section>}
    {screen?.errors.map((e, i) => <p role="alert" className="error-text" key={i}>{e}</p>)}
    {tab === 'installed' && screen?.installed.map(p => <section className="account-card" key={`${p.id}:${p.scope}:${p.projectPath ?? ''}`}>
      <strong>{p.id}</strong> <span className="muted">{p.version} · {p.scope}</span><p>{p.enabled ? '활성화됨' : '비활성화됨'}</p>
      {typeof p.projectEnabled === 'boolean' && <p>프로젝트에서 {p.projectEnabled ? '활성화됨' : '비활성화됨'}</p>}
      <div className="card-row">{screen.scopes.includes(p.scope) && has(p.enabled ? 'disable' : 'enable') && <button disabled={busy} onClick={() => void act({ action: p.enabled ? 'disable' : 'enable', target: p.id, scope: p.scope })}>{p.enabled ? '비활성화' : '활성화'}</button>}{screen.scopes.includes(p.scope) && has('update') && <button disabled={busy} onClick={() => void act({ action: 'update', target: p.id, scope: p.scope })}>업데이트</button>}{screen.scopes.includes(p.scope) && has('uninstall') && <button disabled={busy} onClick={() => void act({ action: 'uninstall', target: p.id, scope: p.scope })}>제거</button>}</div>
      {screen.keepDataSupported && screen.scopes.includes(p.scope) && has('uninstall') && <button disabled={busy} onClick={() => void act({ action: 'uninstall', target: p.id, scope: p.scope, keepData: true })}>데이터를 보존하고 제거</button>}
    </section>)}
    {tab === 'available' && screen?.available.map(p => <section className="account-card" key={p.pluginId}><strong>{p.name}</strong> <span className="muted">{p.marketplaceName}</span><p>{p.description}</p>{has('install') && <button disabled={busy || !scope} onClick={() => void act({ action: 'install', target: p.pluginId, scope })}>설치</button>}</section>)}
    {tab === 'marketplaces' && screen?.marketplaces.map(m => <section className="account-card" key={m.name}><strong>{m.name}</strong><p className="muted">{m.repo ?? m.url ?? m.path ?? m.source}</p><div className="card-row">{has('marketplace-update') && <button disabled={busy} onClick={() => void act({ action: 'marketplace-update', target: m.name })}>업데이트</button>}{has('marketplace-remove') && <button disabled={busy} onClick={() => void act({ action: 'marketplace-remove', target: m.name })}>제거</button>}</div></section>)}
    {screen && tab === 'installed' && !screen.installed.length && <p className="muted">설치된 플러그인이 없습니다.</p>}
    {screen && (has('install') || has('marketplace-add')) && <form className="card-row" onSubmit={e => { e.preventDefault(); if (target.trim()) void act({ action: tab === 'marketplaces' ? 'marketplace-add' : 'install', target: target.trim(), ...(tab !== 'marketplaces' && scope ? { scope } : {}) }) }}>
      <input aria-label={tab === 'marketplaces' ? '마켓플레이스 소스' : '플러그인 ID'} placeholder={tab === 'marketplaces' ? '마켓플레이스 소스' : '플러그인 ID'} value={target} onChange={e => setTarget(e.target.value)} />
      {tab !== 'marketplaces' && !!screen.scopes.length && <select aria-label="설치 범위" value={scope} onChange={e => setScope(e.target.value)}>{screen.scopes.map(s => <option key={s}>{s}</option>)}</select>}
      <button disabled={busy || !target.trim() || (tab !== 'marketplaces' && !scope)}>{tab === 'marketplaces' ? '마켓플레이스 추가' : '설치'}</button>
    </form>}
  </div>
}

export function PluginsPanel({ projectId, accountId }: { projectId?: string; accountId?: string }) {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [error, setError] = useState('')
  useEffect(() => { let alive = true; void api.invoke('accounts.list').then(rows => { if (alive) setAccounts(rows.filter(r => r.installed).map(r => r.account)) }).catch(e => alive && setError(errText(e))); return () => { alive = false } }, [])
  return <div className="plugins-panel">{error && <p role="alert">{error}</p>}{orderMcpAccounts(accounts, accountId).map(account => <details key={account.id} open>
    <summary>{account.name} · {account.provider === 'codex' ? 'Codex' : 'Claude'}</summary>
    {account.provider === 'codex' ? <CodexPluginsPanel accountId={account.id} projectId={projectId} /> : <ClaudePluginsPanel key={projectId} accountId={account.id} projectId={projectId} />}
  </details>)}</div>
}
