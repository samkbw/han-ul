import { t } from '../../../shared/i18n'
import { useState } from 'react'
import type { McpAdd, McpScreen, McpServer } from '@shared/ipc-types'

const pairs = (value: unknown) => Object.entries((value ?? {}) as Record<string, string>).map(([key, value]) => `${key}=${value}`)
function record(lines: string[]): Record<string, string> {
  const result: Record<string, string> = {}
  for (const line of lines.filter(Boolean)) {
    const at = line.indexOf('=')
    if (at < 1) throw new Error(t('settings:invalidPairs'))
    const key = line.slice(0, at)
    if (Object.hasOwn(result, key)) throw new Error(t('settings:duplicateName', { name: key }))
    result[key] = line.slice(at + 1)
  }
  return result
}
function Lines({ label, addLabel, value, onChange, pairs: isPairs = false }: { label: string; addLabel: string; value: string[]; onChange: (v: string[]) => void; pairs?: boolean }) {
  return <div className="field"><span>{label}</span>{value.map((v, i) => {
    const at = v.indexOf('=')
    const key = at < 0 ? v : v.slice(0, at), content = at < 0 ? '' : v.slice(at + 1)
    const update = (next: string) => onChange(value.map((s, n) => n === i ? next : s))
    return <div className="mcp-input-row" key={i}>{isPairs ? <><input aria-label={t('settings:lineName', { label, number: i + 1 })} placeholder={t('settings:name')} value={key} onChange={e => update(`${e.target.value}=${content}`)} /><input aria-label={t('settings:lineValue', { label, number: i + 1 })} placeholder={t('settings:value')} value={content} onChange={e => update(`${key}=${e.target.value}`)} /></> : <input aria-label={`${label} ${i + 1}`} value={v} onChange={e => update(e.target.value)} />}<button type="button" aria-label={t('settings:deleteLine', { label, number: i + 1 })} onClick={() => onChange(value.filter((_, n) => n !== i))}>×</button></div>
  })}<button type="button" onClick={() => onChange([...value, ''])}>+ {addLabel}</button></div>
}
export function McpServerForm({ provider, screen, server, busy, onSave, onCancel, onUninstall }: { provider: string; screen: McpScreen; server?: McpServer; busy: boolean; onSave: (value: McpAdd) => Promise<void>; onCancel: () => void; onUninstall?: () => void }) {
  const config = server?.config ?? {}
  const [name, setName] = useState(server?.name ?? '')
  const [transport, setTransport] = useState(server ? ('url' in config ? 'http' : 'stdio') : screen.transports[0] ?? '')
  const [target, setTarget] = useState(String(config.command ?? config.url ?? ''))
  const [args, setArgs] = useState<string[]>((config.args ?? []) as string[])
  const [env, setEnv] = useState(pairs(config.env))
  const [envVars, setEnvVars] = useState<string[]>((config.env_vars ?? []) as string[])
  const [cwd, setCwd] = useState(String(config.cwd ?? ''))
  const [headers, setHeaders] = useState(pairs(config.http_headers))
  const [envHeaders, setEnvHeaders] = useState(pairs(config.env_http_headers))
  const [token, setToken] = useState(String(config.bearer_token_env_var ?? ''))
  const [scope, setScope] = useState(screen.scopes[0] ?? '')
  const [error, setError] = useState('')
  const field = (key: string) => provider === 'codex' && screen.actions.includes('save') && screen.configFields?.includes(key)
  const submit = async () => {
    try {
      setError('')
      if (!server && screen.servers.some(s => s.name === name.trim())) throw new Error(t('settings:serverExists'))
      const value: McpAdd = { name: name.trim(), transport, target, args, env, ...(scope ? { scope } : {}) }
      if (provider === 'codex' && screen.actions.includes('save')) {
        const next = { ...config }
        if (transport === 'stdio') Object.assign(next, { command: target, args, env: record(env), ...(field('env_vars') ? { env_vars: envVars.filter(Boolean) } : {}), ...(field('cwd') ? { cwd: cwd || null } : {}) })
        else Object.assign(next, { url: target, ...(field('http_headers') ? { http_headers: record(headers) } : {}), ...(field('env_http_headers') ? { env_http_headers: record(envHeaders) } : {}), ...(field('bearer_token_env_var') ? { bearer_token_env_var: token || null } : {}) })
        value.config = next
      } else record(env)
      await onSave(value)
    } catch (e) { setError(String(e instanceof Error ? e.message : e)) }
  }
  return <form className="mcp-server-form" onSubmit={e => { e.preventDefault(); void submit() }}>
    <div className="card-head"><h3>{server ? t('settings:editServer', { name: server.name }) : provider === 'codex' ? t('settings:customMcp') : t('settings:addServer')}</h3>{onUninstall && <button type="button" className="danger" disabled={busy} onClick={onUninstall}>{t('settings:remove')}</button>}</div>
    <fieldset disabled={busy}>
      <label className="field"><span>{t('settings:name')}</span><input required value={name} disabled={!!server} onChange={e => setName(e.target.value)} /></label>
      <div className="field"><span>{t('settings:type')}</span><div className="card-row" role="tablist" aria-label={t('settings:connectionType')}>{screen.transports.map(t => <button type="button" role="tab" aria-selected={transport === t} disabled={!!server} key={t} onClick={() => { setTransport(t); setTarget('') }}>{t === 'http' ? 'Streamable HTTP' : t === 'stdio' ? 'STDIO' : t}</button>)}</div></div>
      {server && <p className="muted small-text">{t('settings:changeTypeHint')}</p>}
      <label className="field"><span>{transport === 'stdio' ? t('settings:command') : 'URL'}</span><input required value={target} onChange={e => setTarget(e.target.value)} /></label>
      {transport === 'stdio' ? <>
        <Lines label={t('settings:args')} addLabel={t('settings:addArgs')} value={args} onChange={setArgs} />
        <Lines label={t('settings:env')} addLabel={t('settings:addEnv')} value={env} onChange={setEnv} pairs />
        {field('env_vars') && <Lines label={t('settings:envVars')} addLabel={t('settings:addEnvVars')} value={envVars} onChange={setEnvVars} />}
        {field('cwd') && <label className="field"><span>{t('settings:workingDirectory')}</span><input value={cwd} onChange={e => setCwd(e.target.value)} /></label>}
      </> : <>
        {field('http_headers') && <Lines label={t('settings:headers')} addLabel={t('settings:addHeaders')} value={headers} onChange={setHeaders} pairs />}
        {field('env_http_headers') && <Lines label={t('settings:envHeaders')} addLabel={t('settings:addEnvHeaders')} value={envHeaders} onChange={setEnvHeaders} pairs />}
        {field('bearer_token_env_var') && <label className="field"><span>{t('settings:bearerToken')}</span><input value={token} onChange={e => setToken(e.target.value)} /></label>}
      </>}
      {!!screen.scopes.length && <label className="field"><span>{t('settings:configScope')}</span><select className="select" value={scope} onChange={e => setScope(e.target.value)}>{screen.scopes.map(s => <option key={s}>{s}</option>)}</select></label>}
      {error && <p role="alert" className="error-text">{error}</p>}
      <div className="card-row"><button type="button" onClick={onCancel}>{t('common:cancel')}</button><button type="submit">{t('common:save')}</button></div>
    </fieldset>
  </form>
}
