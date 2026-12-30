import { t } from '../../../shared/i18n'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, errText } from '../api'
import { CodexPluginsRequests, matchesCodexPluginsProject } from '../../../shared/codexPlugins'
import type { CodexPlugin, CodexPluginAction, CodexPluginsScreen } from '../../../shared/codexPlugins'

export function CodexPluginsPanel({ accountId, projectId }: { accountId: string; projectId?: string }) {
  const [screen, setScreen] = useState<CodexPluginsScreen | null>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [mutationError, setMutationError] = useState('')
  const [tab, setTab] = useState('plugin/installed'), [source, setSource] = useState('')
  const [detail, setDetail] = useState<any>()
  const requests = useMemo(() => new CodexPluginsRequests(), [accountId, projectId])
  const mutating = useRef<typeof requests | null>(null)
  const load = useCallback(async (force = false) => {
    const current = requests.begin()
    setBusy(true); setError('')
    try {
      if (!force) {
        const cached = await api.invoke('codexPlugins.cached', accountId, projectId)
        if (cached && current()) setScreen(cached)
      }
      const result = await api.invoke('codexPlugins.list', accountId, projectId, force)
      if (current()) setScreen(result)
    }
    catch (e) { if (current()) setError(errText(e)) } finally { if (current()) setBusy(false) }
  }, [accountId, projectId, requests])
  useLayoutEffect(() => {
    requests.activate(); setScreen(null); setDetail(undefined); setSource(''); setTab('plugin/installed'); setMutationError('')
    void load()
    const unsubscribe = api.onCodexPluginsChanged(event => { if (mutating.current !== requests && matchesCodexPluginsProject(event, accountId, projectId)) void load(true) })
    return () => { requests.cancel(); unsubscribe() }
  }, [load, accountId, projectId, requests])
  const act = async (request: CodexPluginAction) => {
    const current = requests.begin()
    if (request.method !== 'plugin/read') mutating.current = requests
    setBusy(true); setError(''); setMutationError('')
    try {
      const result = await api.invoke('codexPlugins.action', accountId, projectId, request)
      if (!current()) return
      setScreen(result.screen); setDetail(result.detail); setMutationError(result.screen.mutationError ?? '')
      if (request.method === 'marketplace/add' && !result.screen.mutationError) setSource('')
    } catch (e) { if (current()) setError(errText(e)) }
    finally {
      if (mutating.current === requests) mutating.current = null
      if (current()) setBusy(false)
    }
  }
  const has = (method: string) => screen?.methods.includes(method)
  const tabs = [['plugin/installed', t('settings:installed')], ['plugin/list', t('settings:browse')], ['marketplaces', t('settings:marketplaces')], ['skills/list', t('settings:skills')], ['hooks/list', t('settings:hooks')]].filter(([method]) => has(method === 'marketplaces' ? 'plugin/list' : method))
  const active = tabs.some(([id]) => id === tab) ? tab : tabs[0]?.[0]
  const plugin = (p: CodexPlugin) => <section className="account-card" key={p.id}>
    <strong>{p.name}</strong> <span className="muted">{p.marketplaceName} · {p.version}</span><p>{p.description}</p>
    <div className="card-row">{has('plugin/read') && <button disabled={busy} onClick={() => void act({ method: 'plugin/read', plugin: p })}>{t('settings:pluginDetails')}</button>}
      {p.installed ? has('plugin/uninstall') && <button disabled={busy || p.installPolicy === 'INSTALLED_BY_DEFAULT'} onClick={() => void act({ method: 'plugin/uninstall', pluginId: p.id })}>{t('settings:remove')}</button> : has('plugin/install') && <button disabled={busy || p.installPolicy === 'NOT_AVAILABLE' || p.availability === 'DISABLED_BY_ADMIN'} onClick={() => void act({ method: 'plugin/install', plugin: p })}>{t('settings:install')}</button>}</div>
  </section>
  return <div aria-label={t('settings:codexPlugins')}>
    <nav className="card-row" aria-label={t('settings:codexPluginCategories')}>{tabs.map(([id, title]) => <button key={id} aria-pressed={active === id} onClick={() => { setTab(id); setDetail(undefined) }}>{title}</button>)}<button disabled={busy} onClick={() => void load(true)}>{t('settings:refresh')}</button><small className="muted" role="status">{busy && t('settings:reading')}</small></nav>
    {error && <p role="alert" className="error-text">{error}</p>}{mutationError && <p role="alert" className="error-text">{mutationError}</p>}{screen?.errors.map((e, i) => <p role="alert" className="error-text" key={i}>{e}</p>)}
    {active === 'plugin/installed' && (screen?.installed.length ? screen.installed.map(plugin) : <p className="muted">{t('settings:noPlugins')}</p>)}
    {active === 'plugin/list' && screen?.available.map(plugin)}
    {active === 'marketplaces' && <>{screen?.marketplaces.map(m => <section className="account-card" key={m.name}><strong>{m.name}</strong><p>{m.path}</p><div className="card-row">{has('marketplace/upgrade') && <button disabled={busy} onClick={() => void act({ method: 'marketplace/upgrade', marketplaceName: m.name })}>{t('settings:update')}</button>}{has('marketplace/remove') && <button disabled={busy} onClick={() => void act({ method: 'marketplace/remove', marketplaceName: m.name })}>{t('settings:remove')}</button>}</div></section>)}
      {has('marketplace/add') && <form className="card-row" onSubmit={e => { e.preventDefault(); if (source.trim()) void act({ method: 'marketplace/add', source: source.trim() }) }}><input aria-label={t('settings:codexMarketplaceSource')} placeholder={t('settings:marketplaceSource')} value={source} onChange={e => setSource(e.target.value)} /><button disabled={busy || !source.trim()}>{t('settings:addMarketplace')}</button></form>}</>}
    {active === 'skills/list' && screen?.skills.map(s => <section className="account-card" key={s.path}><strong>{s.name}</strong><p>{s.description}</p><p className="muted">{s.enabled ? t('settings:enabled') : t('settings:disabled')} · {s.scope} · {s.path}</p>{has('skills/config/write') && <button disabled={busy} onClick={() => void act({ method: 'skills/config/write', path: s.path, enabled: !s.enabled })}>{s.enabled ? t('settings:disable') : t('settings:enable')}</button>}</section>)}
    {active === 'hooks/list' && (screen?.hooks.length ? screen.hooks.map(h => <section className="account-card" key={h.key}><strong>{h.eventName}</strong><p>{h.command ?? h.handlerType}</p><p className="muted">{h.enabled ? t('settings:enabled') : t('settings:disabled')} · {h.trustStatus} · {h.sourcePath}</p>{h.statusMessage && <p>{h.statusMessage}</p>}</section>) : <p className="muted">{t('settings:noHooks')}</p>)}
    {detail !== undefined && <section className="account-card"><div className="card-row"><strong>{t('settings:pluginDetailTitle')}</strong><button onClick={() => setDetail(undefined)}>{t('common:close')}</button></div><h4>{detail.plugin?.summary?.name}</h4><p>{detail.plugin?.description}</p>
      {detail.plugin?.skills?.map((s: any) => <p key={s.name}>{s.name} · {s.description}</p>)}
      {detail.plugin?.hooks?.map((h: any) => <p key={h.key}>{h.eventName}</p>)}
      {detail.plugin?.mcpServers?.map((name: string) => <p key={name}>{name}</p>)}</section>}
  </div>
}
