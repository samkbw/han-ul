import { useState } from 'react'
import type { McpAdd, McpScreen, McpServer } from '@shared/ipc-types'

const pairs = (value: unknown) => Object.entries((value ?? {}) as Record<string, string>).map(([key, value]) => `${key}=${value}`)
function record(lines: string[]): Record<string, string> {
  const result: Record<string, string> = {}
  for (const line of lines.filter(Boolean)) {
    const at = line.indexOf('=')
    if (at < 1) throw new Error('환경 변수·헤더는 이름=값으로 입력해 주세요.')
    const key = line.slice(0, at)
    if (Object.hasOwn(result, key)) throw new Error(`중복된 이름: ${key}`)
    result[key] = line.slice(at + 1)
  }
  return result
}
function Lines({ label, value, onChange, pairs: isPairs = false }: { label: string; value: string[]; onChange: (v: string[]) => void; pairs?: boolean }) {
  return <div className="field"><span>{label}</span>{value.map((v, i) => {
    const at = v.indexOf('=')
    const key = at < 0 ? v : v.slice(0, at), content = at < 0 ? '' : v.slice(at + 1)
    const update = (next: string) => onChange(value.map((s, n) => n === i ? next : s))
    return <div className="mcp-input-row" key={i}>{isPairs ? <><input aria-label={`${label} 이름 ${i + 1}`} placeholder="이름" value={key} onChange={e => update(`${e.target.value}=${content}`)} /><input aria-label={`${label} 값 ${i + 1}`} placeholder="값" value={content} onChange={e => update(`${key}=${e.target.value}`)} /></> : <input aria-label={`${label} ${i + 1}`} value={v} onChange={e => update(e.target.value)} />}<button type="button" aria-label={`${label} ${i + 1} 삭제`} onClick={() => onChange(value.filter((_, n) => n !== i))}>×</button></div>
  })}<button type="button" onClick={() => onChange([...value, ''])}>+ {label} 추가</button></div>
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
      if (!server && screen.servers.some(s => s.name === name.trim())) throw new Error('같은 이름의 서버가 이미 있습니다.')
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
    <div className="card-head"><h3>{server ? `${server.name} MCP 수정` : provider === 'codex' ? '사용자 지정 MCP 연결' : '서버 추가'}</h3>{onUninstall && <button type="button" className="danger" disabled={busy} onClick={onUninstall}>제거</button>}</div>
    <fieldset disabled={busy}>
      <label className="field"><span>이름</span><input required value={name} disabled={!!server} onChange={e => setName(e.target.value)} /></label>
      <div className="field"><span>유형</span><div className="card-row" role="tablist" aria-label="연결 유형">{screen.transports.map(t => <button type="button" role="tab" aria-selected={transport === t} disabled={!!server} key={t} onClick={() => { setTransport(t); setTarget('') }}>{t === 'http' ? 'Streamable HTTP' : t === 'stdio' ? 'STDIO' : t}</button>)}</div></div>
      {server && <p className="muted small-text">MCP 서버 유형을 바꾸려면 먼저 제거해 주세요.</p>}
      <label className="field"><span>{transport === 'stdio' ? '실행 명령' : 'URL'}</span><input required value={target} onChange={e => setTarget(e.target.value)} /></label>
      {transport === 'stdio' ? <>
        <Lines label="인수" value={args} onChange={setArgs} />
        <Lines label="환경 변수" value={env} onChange={setEnv} pairs />
        {field('env_vars') && <Lines label="전달할 환경 변수" value={envVars} onChange={setEnvVars} />}
        {field('cwd') && <label className="field"><span>작업 디렉터리</span><input value={cwd} onChange={e => setCwd(e.target.value)} /></label>}
      </> : <>
        {field('http_headers') && <Lines label="헤더" value={headers} onChange={setHeaders} pairs />}
        {field('env_http_headers') && <Lines label="환경 변수에서 가져올 헤더" value={envHeaders} onChange={setEnvHeaders} pairs />}
        {field('bearer_token_env_var') && <label className="field"><span>Bearer 토큰 환경 변수</span><input value={token} onChange={e => setToken(e.target.value)} /></label>}
      </>}
      {!!screen.scopes.length && <label className="field"><span>설정 범위</span><select className="select" value={scope} onChange={e => setScope(e.target.value)}>{screen.scopes.map(s => <option key={s}>{s}</option>)}</select></label>}
      {error && <p role="alert" className="error-text">{error}</p>}
      <div className="card-row"><button type="button" onClick={onCancel}>취소</button><button type="submit">저장</button></div>
    </fieldset>
  </form>
}
