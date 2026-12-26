import { TEAM_LABELS } from '../teamLabels'
import type { FollowUpSettings, FollowUpMode } from '@shared/codexFollowups'
import { MessengerSettingsFields } from '../messenger/MessengerSettingsFields'
import { PluginsPanel } from './PluginsPanel'
import { ShortcutsSettings } from './ShortcutsSettings'
// 설정 판(오른쪽에서 나옴): 화면·계정·규칙·권한·알림·저장 공간. 처음 실행 때는 규칙 합치기만 묻는다.
import { useEffect, useRef, useState } from 'react'
import { McpSettings } from './McpSettings'
import type { BasicWorkspace, CliUpdateResult, IpcChannels, LoginInfo, Project, CloseAction } from '@shared/ipc-types'
import { formatSize } from '@shared/presentation'
import { usageWindowKind } from '@shared/usageWindows'
import { api, errText } from '../api'
import { teamExclusionDisplay } from './TeamStrip'
import { holdTitleBar } from '../menuDismiss'
import { BrowserSites } from './BrowserSites'
import { AccountPermissions } from './AccountPermissions'
import { AccountPrivacySettings } from './AccountPrivacySettings'
import { CodexConnectionsSettings } from './CodexConnectionsSettings'
import { ModelSelect } from './ModelSelect'
import { EffortSelect } from './EffortSelect'
import { RulesMerge, RulesSettings, type RulesSettingsHandle } from './RulesSettings'
import { OPEN_ON_LAUNCH_OPTIONS } from '../uiLogic'
import { FontSettings } from '../settings/FontSettings'
import { DisplaySettings } from '../settings/DisplaySettings'
import { useWindowState } from '../useScreenMode'
import { ScheduleSettingsFields } from '../schedule/ScheduleSettingsFields'
import { useBackdropDismiss } from '../useBackdropDismiss'
import { confirmDialog } from '../confirm'
import { VersionSettings } from '../help/VersionSettings'

/** 공식 설치 안내 문서(설치 방법은 한울에 적지 않고 공식 문서를 따른다) */
const INSTALL_DOCS: Record<'claude' | 'codex', string> = {
  claude: 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli'
}

type AccountRow = ReturnType<IpcChannels['accounts.list']>[number]
/** autoExcluded: 지금 대화가 자동 단독으로 바뀌어 이 계정이 빠진 이유(직접 제외 스위치와 따로) */
function AccountCard({ row, refresh, autoExcluded }: { row: AccountRow; refresh: () => Promise<void>; autoExcluded?: string }) {
  const exclusion = teamExclusionDisplay(row.account.teamExcluded, autoExcluded)
  const [cliUpdate, setCliUpdate] = useState<CliUpdateResult | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  // accounts.list에 맡은 일 기본 깊이가 아직 없으면 'AI 기본값 따름'으로 보여 준다
  const [effort, setEffort] = useState<string>(String((row.account as { workerEffort?: string }).workerEffort ?? 'default'))
  const [alias, setAlias] = useState(row.account.name)
  useEffect(() => setAlias(row.account.name), [row.account.name])
  const [usage, setUsage] = useState<Awaited<ReturnType<typeof api.invoke<'accounts.usage'>>> | null>(null)
  const [info, setInfo] = useState<LoginInfo | null>(null)
  const loadInfo = (refreshInfo: boolean) => api.invoke('accounts.loginInfo', row.account.id, refreshInfo).then(setInfo).catch(e => setError(errText(e)))
  useEffect(() => { if (row.installed) void loadInfo(false) }, [row.account.id, row.installed, row.login])
  async function run(label: string, work: () => Promise<unknown>) {
    setBusy(label); setError('')
    try { await work() } catch (e) { setError(errText(e)) } finally { setBusy('') }
  }
  return <section className="settings-card fade-in">
    <div className="card-head"><strong className="account-provider provider-mark" data-provider={row.account.provider}>{row.account.name}</strong>
      <span className={`badge ${row.login === 'ok' ? 'ok' : 'warn'}`}>{row.installed ? row.login === 'ok' ? '로그인됨' : '로그인 필요' : '설치 안 됨'}</span>
      {exclusion.label && <span className="badge">{exclusion.label}</span>}</div>
    {!row.installed && <p className="muted">공식 도구가 설치되지 않았습니다. <a href={INSTALL_DOCS[row.account.provider]} target="_blank" rel="noreferrer">공식 설치 안내 열기</a> (설치 후 한울을 다시 시작해 주세요)</p>}
    {row.installed && <div className="card-row">
      <span>CLI 버전 {row.version ?? '확인할 수 없음'}</span>
      {row.cliAutoUpdateDisabled || cliUpdate?.status === 'disabled' ? <span className="muted">자동 업데이트 꺼짐</span> :
        <button disabled={!!busy} onClick={() => void run('버전을 확인하고 업데이트하는 중…', async () => {
          setCliUpdate(null)
          const result = await api.invoke('accounts.updateCli', row.account.id)
          setCliUpdate(result)
          if (result.status === 'done' || result.status === 'latest') await refresh()
        })}>업데이트</button>}
      {cliUpdate?.status === 'done' && <span role="status">설치된 버전 {cliUpdate.version} · 적용하려면 한울을 다시 시작해 주세요.</span>}
      {cliUpdate?.status === 'latest' && <span role="status">이미 최신 버전입니다.</span>}
      {cliUpdate?.status === 'error' && <span role="alert" className="error-text">{cliUpdate.message}</span>}
    </div>}
    {row.account.provider === 'claude' && row.isDefault && <ClaudeSdkStatus />}
    {row.installed && <div className="login-info" aria-label="로그인 정보">
      {!info ? <p className="muted small-text">로그인 정보를 읽는 중…</p> : info.loggedIn ? <dl>
        {info.email && <><dt>계정</dt><dd>{info.email}</dd></>}
        {info.plan && <><dt>요금제</dt><dd>{info.plan}</dd></>}
        {info.method && <><dt>로그인 방식</dt><dd>{info.method}</dd></>}
        {info.org && <><dt>조직</dt><dd>{info.org}</dd></>}
      </dl> : <p className="muted small-text">로그인되어 있지 않습니다.{info.note ? ` (${info.note})` : ''}</p>}
      {info && <small className="muted">{row.isDefault ? '이 PC의 기본 로그인 · ' : ''}확인: {new Date(info.checkedAt).toLocaleTimeString('ko-KR')} <button className="link small" onClick={() => void loadInfo(true)}>다시 확인</button></small>}
    </div>}
    <div className="card-row">
      <label className="inline">별칭 <input aria-label="계정 별칭" value={alias} maxLength={30} disabled={!!busy} onChange={e => setAlias(e.target.value)} /></label>
      <button disabled={!!busy || alias.trim() === row.account.name} onClick={() => void run('별칭을 저장하는 중…', async () => { await api.invoke('accounts.rename', row.account.id, alias); await refresh() })}>별칭 저장</button>
    </div>
    <div className="card-row">
      <button aria-expanded={showSettings} onClick={() => setShowSettings(show => !show)}>{row.account.provider === 'claude' ? 'Claude' : 'Codex'} 설정 열기</button>
      <button disabled={!!busy || !row.installed} onClick={() => void run(row.account.provider === 'codex' ? '브라우저에서 로그인을 마쳐 주세요…' : '로그인 창에서 완료해 주세요…', async () => { await api.invoke('accounts.login', row.account.id); await loadInfo(true); await refresh() })}>로그인</button>
      {busy && row.account.provider === 'codex' && busy.startsWith('브라우저') && <button onClick={() => void api.invoke('accounts.loginCancel', row.account.id).catch(e => setError(errText(e)))}>로그인 취소</button>}
      <button disabled={!!busy || !row.installed || row.login !== 'ok'} title={row.isDefault ? '이 PC의 로그인이 끊깁니다(다른 프로그램 포함)' : '이 계정의 로그인을 끊습니다'}
        onClick={() => void run('연결을 끊는 중…', async () => { if (await api.invoke('accounts.logout', row.account.id)) { await loadInfo(true); await refresh() } })}>연결 끊기</button>
      {!row.isDefault && <button className="danger" disabled={!!busy} onClick={() => void run('계정을 지우는 중…', async () => { if (await api.invoke('accounts.remove', row.account.id)) await refresh() })}>계정 지우기</button>}
      <button disabled={!!busy || row.login !== 'ok'} onClick={() => void run('사용량을 읽는 중…', async () => setUsage(await api.invoke('accounts.usage', row.account.id, undefined, true)))}>사용량 확인</button>
    </div>
    <div className="card-row">
      <span className="inline">일 맡을 때 <ModelSelect provider={row.account.provider} value={row.account.workerModel}
        disabled={!!busy || row.login !== 'ok'} onChange={model => void run('저장 중…', async () => { await api.invoke('accounts.workerModel', row.account.id, model); await refresh() })} /></span>
      <label className="inline">일 맡을 때 생각 깊이 <EffortSelect provider={row.account.provider} model={row.account.workerModel} value={effort} disabled={!!busy || row.login !== 'ok'}
        onChange={v => { const before = effort; setEffort(v); void run('저장 중…', async () => { try { await api.invoke('accounts.workerEffort', row.account.id, v) } catch (e) { setEffort(before); throw e } }) }} /></label>
    </div>
    <div className="card-row team-exclude">
      <label className="switch"><input type="checkbox" checked={exclusion.checked} disabled={exclusion.automatic || !!busy}
        onChange={e => { const v = e.target.checked; void run('저장 중…', async () => { await api.invoke('accounts.teamExclude', row.account.id, v); await refresh() }) }} /><span className="switch-track" />팀원에서 제외</label>
      {exclusion.label && <small className="team-excluded-state">{exclusion.label}</small>}
      <small className="muted">로그인은 그대로 두고, 이 계정에는 일을 맡기지 않습니다. 리드로는 쓸 수 있습니다.</small>
    </div>
    <div className="card-row"><AccountPrivacySettings id={row.account.id} provider={row.account.provider} installed={row.installed} loggedIn={row.login === 'ok'} /></div>
    {showSettings && <div className="muted small-text">
      <p>원래 프로그램의 설정은 /config 로 엽니다. 대화창 위 ‘⇄ CLI로 전환’을 누르거나, 터미널에서 {row.account.provider}를 연 뒤 /config 를 입력하세요.</p>
      {!row.isDefault && <p>터미널에서는 이 계정의 설정 폴더를 사용해야 합니다: {row.account.provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'} = {row.account.home}</p>}
    </div>}
    {busy && <p role="status" className="muted"><span className="spinner" /> {busy}</p>}
    {usage && <div className="usage fade-in">{usage.unlimited && <p>{TEAM_LABELS.usageUnlimited}</p>}{usage.blocked && <p>{TEAM_LABELS.usageBlocked(usage.blocked.reason, usage.blocked.resetsAt ? new Date(usage.blocked.resetsAt * 1000).toLocaleString('ko-KR') : undefined)}</p>}{usage.windows.map(w => <p key={w.label}>{usageWindowKind(w) === 'five_hour' ? '5시간' : usageWindowKind(w) === 'seven_day' ? '주간' : w.label}: <strong>{Math.round(w.percent * 10) / 10}%</strong> · 초기화: {w.resetsAt ? new Date(w.resetsAt * 1000).toLocaleString('ko-KR') : '알 수 없음'}</p>)}<small className="muted">확인: {new Date(usage.checkedAt).toLocaleString('ko-KR')}</small></div>}
    {error && <p role="alert" className="error-text">{error}</p>}
  </section>
}

/** Claude 연결 부품(공식 Claude Agent SDK): 모든 Claude 계정이 함께 써서 기본 Claude 계정 카드에 한 번만 보인다. 설치는 본체의 동의 창을 거친다 */
function ClaudeSdkStatus() {
  const [status, setStatus] = useState<ReturnType<IpcChannels['sdk.status']> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { void api.invoke('sdk.status').then(setStatus).catch(e => setError(errText(e))) }, [])
  async function install() {
    setBusy(true); setError('')
    try { setStatus(await api.invoke('sdk.install')) } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  return <div aria-label="Claude 연결 부품">
    <div className="card-row"><span>Claude 연결 부품</span>
      {status && <span className={`badge ${status.installed ? 'ok' : 'warn'}`}>{status.installed ? '설치됨' : '설치 안 됨'}</span>}
      {status && <small className="muted">공식 Claude Agent SDK {status.version} · 모든 Claude 계정 공용</small>}
      {status && !status.installed && <button disabled={busy} onClick={() => void install()}>설치</button>}</div>
    {status && !status.installed && <p className="muted">Claude 세션 기록 보기·편집에 필요합니다.</p>}
    {busy && <p role="status" className="muted"><span className="spinner" /> 설치하는 중…</p>}
    {error && <p role="alert" className="error-text">{error}</p>}
  </div>
}

const PAGES = ['일반', '단축키', '계정', '연결', 'MCP', '플러그인', '규칙·권한'] as const
type SettingsPage = typeof PAGES[number]
const sectionPage = (section: string): SettingsPage => PAGES.find(page => page === section) ?? (section === '규칙' || section === '권한' ? '규칙·권한' : '일반')

export function AccountsSettings({ project, firstRun = false, onClose, onWorkspace, initialSection, advanced, mcpProjectId, mcpProvider, teamTarget }: {
  advanced?: boolean; mcpProjectId?: string; mcpProvider?: 'claude' | 'codex'
  /** 자동 제외(자동 단독 전환) 표시에 쓰는 지금 대화·리드. 없으면 직접 제외만 보인다 */
  teamTarget?: Parameters<IpcChannels['team.mode']>[0]
  initialSection?: string; project: Project | null; firstRun?: boolean; onClose: () => void; onWorkspace?: (w: BasicWorkspace) => void
}) {
  const win = useWindowState()
  const [page, setPage] = useState<SettingsPage>(() => sectionPage(initialSection ?? '일반'))
  const rulesSettings = useRef<RulesSettingsHandle>(null)
  const [rows, setRows] = useState<AccountRow[] | null>(null)
  const [items, setItems] = useState<ReturnType<IpcChannels['storage.preview']> | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [showStorageList, setShowStorageList] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [followUp, setFollowUp] = useState<FollowUpSettings | null>(null)
  const [notify, setNotify] = useState(true)
  const [workspace, setWorkspace] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [newAlias, setNewAlias] = useState('')
  const [adding, setAdding] = useState(false)
  const refresh = async () => setRows(await api.invoke('accounts.list'))
  const [autoExcluded, setAutoExcluded] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!teamTarget || !rows) { setAutoExcluded({}); return }
    let request = 0
    const loadMode = () => {
      const current = ++request
      const started = performance.now()
      void api.invoke('team.mode', teamTarget).then(mode => {
        if (current !== request) return
        setAutoExcluded(mode.autoExcluded ?? {})
        console.info(`[계정] 자동 제외 ${Object.keys(mode.autoExcluded ?? {}).length}개 ${Math.round(performance.now() - started)}ms`)
      }).catch(e => console.warn('[계정] 자동 제외 판단', errText(e)))
    }
    loadMode()
    const unsubscribe = api.onChatEvent(({ conversationId, event }) => {
      if (event.t === 'refresh' && conversationId === teamTarget.conversationId) loadMode()
    })
    return () => { request++; unsubscribe() }
  }, [rows, teamTarget?.conversationId, teamTarget?.accountId, teamTarget?.provider])
  const work = async (fn: () => Promise<unknown>) => { setError(''); setNote(''); try { await fn(); setNote('완료했습니다.') } catch (e) { setError(errText(e)) } }
  const addAccount = async (provider: 'claude' | 'codex') => {
    const alias = newAlias.trim()
    if (!alias || adding) return
    setAdding(true); setError(''); setNote('')
    try {
      const accounts = await api.invoke('accounts.list')
      const method = provider === 'claude' ? '구독 로그인(claude.ai)' : 'ChatGPT 구독 로그인'
      for (const row of accounts.filter(row => row.account.provider === provider && row.installed)) {
        const info = await api.invoke('accounts.loginInfo', row.account.id, true)
        if (!info.loggedIn || info.method !== method) continue
        const name = provider === 'claude' ? 'Claude' : 'Codex'
        console.info(`[진단] 계정 추가 ${provider} 약관 안내 표시`)
        const confirmed = await confirmDialog({
          title: `${name} 계정 추가`,
          message: `이미 ${name} 구독 계정이 있습니다. 같은 회사 구독 계정을 번갈아 쓰는 것은 약관 위반이 될 수 있으며, 계정 정지 등 책임은 사용자에게 있습니다. (API 키로 로그인할 계정이면 해당하지 않습니다.)`,
          cancelLabel: '취소', confirmLabel: '추가', danger: true
        })
        console.info(`[진단] 계정 추가 ${provider} 약관 안내 ${confirmed ? '추가' : '취소'}`)
        if (!confirmed) return
        break
      }
      await work(async () => { await api.invoke('accounts.add', provider, alias); setNewAlias(''); await refresh() })
    } catch (e) { setError(errText(e)) } finally { setAdding(false) }
  }
  const leaveRules = (proceed: () => void) => {
    if (closing) return
    if (page === '규칙·권한' && rulesSettings.current) rulesSettings.current.leave(proceed)
    else proceed()
  }
  const pickPage = (next: SettingsPage) => {
    if (next !== page) leaveRules(() => setPage(next))
  }
  const close = () => leaveRules(() => { setClosing(true); window.setTimeout(onClose, 180) })
  const dismiss = useBackdropDismiss(close, { confirmTyped: false }) // 설정은 바꾸는 즉시 저장되는 창이라 닫을 때 묻지 않는다(Windows·VS Code 설정과 같음)
  useEffect(() => { if (initialSection) pickPage(sectionPage(initialSection)) }, [initialSection])
  useEffect(() => {
    if (firstRun) return
    return api.onChatEvent(({ event }) => { if (event.t === 'refresh') void api.invoke('settings.codexFollowUp').then(setFollowUp).catch(e => setError(errText(e))); if (event.t === 'accountsChanged') void refresh().catch(e => setError(errText(e))) })
  }, [firstRun])
  useEffect(() => {
    if (!firstRun) {
      void refresh().catch(e => { setRows([]); setError(errText(e)) })
      void api.invoke('settings.codexFollowUp').then(setFollowUp).catch(e => setError(errText(e)))
      void api.invoke('settings.notifications').then(setNotify).catch(e => setError(errText(e)))
      void api.invoke('basic.workspace').then(w => setWorkspace(w.path)).catch(e => setError(errText(e)))
      void api.invoke('storage.preview').then(setItems).catch(e => { setItems([]); setError(errText(e)) })
    }
  }, [project?.id, firstRun])
  // 본창 안 설정: 열려 있는 동안 제목줄 끌기를 끄고, 제목줄을 눌러도 닫는다(끌기 영역에서는 누르기 이벤트가 오지 않음)
  useEffect(() => {
    if (firstRun || !advanced) return
    const release = holdTitleBar()
    const down = (e: PointerEvent) => { if ((e.target as Element | null)?.closest?.('.app-header')) dismiss.request() }
    window.addEventListener('pointerdown', down, true)
    return () => { release(); window.removeEventListener('pointerdown', down, true) }
  })
  useEffect(() => {
    if (firstRun) return
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) dismiss.request() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  })

  const status = <>{note && <p role="status" className="note-text">{note}</p>}{error && <p role="alert" className="error-text">{error}</p>}</>
  const codex = rows?.find(row => row.isDefault && row.account.provider === 'codex')

  if (firstRun) return <div className="modal-backdrop"><div className="modal settings-first" role="dialog" aria-modal="true" aria-label="전역 규칙 설정">
    <h2>전역 규칙 설정</h2><RulesMerge firstRun onDone={onClose} />
  </div></div>

  return <div className={`panel-backdrop ${closing ? 'out' : ''}`} onInput={dismiss.backdrop.onInput} onMouseDown={dismiss.backdrop.onMouseDown} onClick={dismiss.backdrop.onClick}>
    <aside className={`settings-panel ${closing ? 'out' : ''}`} role="dialog" aria-modal="true" aria-label="설정">
      <div className="panel-head"><h2>설정</h2><button className="icon-btn" aria-label="닫기" title="닫기 (Esc)" onClick={close}>×</button></div>
      <div className="settings-layout">
      <nav className="settings-menu" aria-label="설정 페이지">{PAGES.map(name => <button key={name} aria-current={page === name ? 'page' : undefined} className={page === name ? 'on' : ''} onClick={() => pickPage(name)}>{name}</button>)}</nav>
      <div className="panel-body">
        {status}
        {page === '일반' && <VersionSettings />}
        {page === '일반' && followUp && followUp.modes.length > 0 && <section className="settings-section">
          <h3>Codex 대화</h3>
          <label className="field"><span>Follow-up behavior</span>
            <select aria-label="Follow-up behavior" value={followUp.modes.includes(followUp.mode) ? followUp.mode : followUp.modes.includes('steer') ? 'steer' : followUp.modes[0]}
              onChange={e => void api.invoke('settings.codexFollowUp', e.target.value as FollowUpMode).then(setFollowUp).catch(err => setError(errText(err)))}>
              {followUp.modes.map(mode => <option key={mode} value={mode}>{mode === 'queue' ? 'Queue' : mode === 'steer' ? 'Steer' : 'Interrupt'}</option>)}
            </select><p className="muted">답변 중 Enter로 보낼 때의 동작을 고릅니다. Queue로 설정하면 Ctrl+Shift+Enter로 현재 작업에 추가하고, Steer로 설정하면 대기열에 넣습니다.</p>
          </label>
        </section>}
        <section hidden={page !== '일반'} id="set-화면" className="settings-section">
          <h3>화면</h3>
          <label className="field"><span>Windows 시작 시 자동 실행</span>
            <input type="checkbox" aria-label="Windows 시작 시 자동 실행" checked={win.launchAtLogin} onChange={e => win.setLaunchAtLogin(e.target.checked)} />
            <p className="muted">켜면 Windows를 시작할 때 창 없이 트레이에서 실행합니다.</p></label>
          {win.launchAtLogin && <label className="field"><span>자동 실행 때 한울 미니도 띄우기</span>
            <input type="checkbox" aria-label="자동 실행 때 한울 미니도 띄우기" checked={win.loginShowMini} onChange={e => win.setLoginShowMini(e.target.checked)} />
            <p className="muted">끔(권장): 트레이만. 켬: 트레이와 한울 미니.</p></label>}
          <div className="field"><span>실행할 때 열 창</span>
            <div className="segmented wide" role="radiogroup" aria-label="실행할 때 열 창">
              {OPEN_ON_LAUNCH_OPTIONS.map(o => <button key={o.value} role="radio" aria-checked={win.openOnLaunch === o.value} className={win.openOnLaunch === o.value ? 'on' : ''} onClick={() => win.setOpenOnLaunch(o.value)}>{o.label}</button>)}
            </div><p className="muted">어느 창을 열든 알림과 트레이는 그대로 동작합니다.</p></div>
          <label className="field"><span>✕ 누를 때</span>
            <select aria-label="✕ 누를 때" value={win.closeAction} onChange={e => win.setCloseAction(e.target.value as CloseAction)}>
              <option value="tray">트레이에 남기기</option><option value="quit">한울 종료</option>
            </select><p className="muted">한울 미니는 ✕를 누르면 숨고, 다른 창은 그 창만 닫힙니다. 트레이에 남기면 알림을 계속 받고, 트레이 아이콘을 누르면 한울 미니가 열립니다. 완전히 종료하려면 트레이 메뉴의 "한울 종료"를 누릅니다.</p></label>
          <DisplaySettings onError={setError} />
          <div className="field"><span>한울 미니 작업 폴더</span>
            <p className="card-row"><span className="mono small-text" title={workspace ?? ''}>{workspace ?? '읽는 중…'}</span>
              <button className="small" onClick={() => void work(async () => { const w = await api.invoke('basic.changeWorkspace'); if (w) { setWorkspace(w.path); onWorkspace?.(w) } })}>바꾸기</button></p>
            <p className="muted">한울 미니에서 AI가 이 폴더에서 일합니다.</p></div>
        </section>
        {page === '일반' && <section id="set-글꼴" className="settings-section"><h3>글꼴</h3><FontSettings onError={setError} /></section>}
        {page === '일반' && <section className="settings-section"><ScheduleSettingsFields onError={setError} /></section>}
        <section hidden={page !== '일반'} id="set-메신저" className="settings-section">
          {page === '일반' && <MessengerSettingsFields onError={setError} />}
        </section>
        {page === '단축키' && <section id="set-단축키" className="settings-section"><h3>단축키</h3><ShortcutsSettings onError={setError} /></section>}
        <section hidden={page !== '플러그인'} id="set-plugins" className="settings-section"><h3>플러그인</h3>{page === '플러그인' && <PluginsPanel projectId={project?.id} />}</section>
        {page === '연결' && <section id="set-연결" className="settings-section">
          <h3>Codex 연결</h3>
          {rows === null ? <div className="skeleton-card" />
            : codex?.installed && codex.login === 'ok' ? <CodexConnectionsSettings />
              : <p className="muted">{codex?.installed ? '기본 Codex 계정에 로그인해 주세요.' : 'Codex가 설치되어 있지 않습니다.'}</p>}
        </section>}
        <section hidden={page !== 'MCP'} id="set-MCP" className="settings-section">
          <h3>MCP</h3>
          {page === 'MCP' && <McpSettings projectId={advanced ? mcpProjectId : project?.id} provider={advanced ? mcpProvider : undefined} />}
        </section>
        <section hidden={page !== '계정'} id="set-계정" className="settings-section">
          <h3>계정</h3>
          {rows === null && <div className="skeleton-card" />}
          {rows?.map(row => <AccountCard key={row.account.id} row={row} refresh={refresh} autoExcluded={autoExcluded[row.account.id]} />)}
          <label className="field"><span>새 계정 별칭</span><input aria-label="새 계정 별칭" value={newAlias} maxLength={30} disabled={adding} onChange={e => setNewAlias(e.target.value)} /></label>
          <div className="card-row">{(['claude', 'codex'] as const).map(provider => <button key={provider} disabled={!newAlias.trim() || adding || rows === null} onClick={() => void addAccount(provider)}>＋ {provider === 'claude' ? 'Claude' : 'Codex'} 계정 추가</button>)}</div>
        </section>
        <section hidden={page !== '규칙·권한'} id="set-규칙" className="settings-section">
          <h3>규칙</h3>
          <RulesSettings ref={rulesSettings} project={project} leadProvider={mcpProvider} />
        </section>
        <section hidden={page !== '규칙·권한'} id="set-권한" className="settings-section">
          <h3>권한</h3>
          {rows === null && <div className="skeleton-card" />}
          {rows?.map(row => <div key={row.account.id} className="settings-card"><strong>{row.account.name}</strong><AccountPermissions id={row.account.id} provider={row.account.provider} /></div>)}
          {page === '규칙·권한' && <BrowserSites onError={setError} />}
        </section>
        <section hidden={page !== '일반'} id="set-알림" className="settings-section">
          <h3>알림</h3>
          <label className="switch"><input type="checkbox" checked={notify} onChange={e => { const v = e.target.checked; setNotify(v); void api.invoke('settings.setNotifications', v).catch(err => { setNotify(!v); setError(errText(err)) }) }} /><span className="switch-track" />Windows 알림 받기</label>
        </section>
        <section hidden={page !== '일반'} id="set-저장 공간" className="settings-section">
          <h3>저장 공간</h3>
          {items === null ? <div className="skeleton-lines"><span /><span /></div> : <>
            <p>이 앱에서 만든 AI 세션 파일 {items.length}개: <strong>{formatSize(items.reduce((sum, i) => sum + i.bytes, 0))}</strong></p>
            <p className="muted">정리하면 AI 세션을 이어 할 수 없습니다. 대화 기록은 앱에 남습니다.</p>
            {items.length > 0 && <button aria-expanded={showStorageList} onClick={() => setShowStorageList(v => !v)}>{showStorageList ? '목록 닫기' : '정리할 세션 고르기'}</button>}
            {showStorageList && items.length > 0 && <>
              <div className="card-row">
                <button onClick={() => setSelected(selected.length === items.length ? [] : items.map(item => item.sessionId))}>{selected.length === items.length ? '전체 해제' : '전체 선택'}</button>
                <button disabled={!selected.length} onClick={() => void work(async () => { await api.invoke('storage.clean', selected); setItems(await api.invoke('storage.preview')); setSelected([]) })}>고른 세션 정리</button>
              </div>
              <div className="storage-list">
                {items.map(item => <label key={item.file} className="choice"><input type="checkbox" checked={selected.includes(item.sessionId)} onChange={e => setSelected(ids => e.target.checked ? [...ids, item.sessionId] : ids.filter(id => id !== item.sessionId))} /><span>{item.title} · {formatSize(item.bytes)} <span className="mono small-text muted">{item.file}</span></span></label>)}
              </div>
            </>}
          </>}
        </section>
      </div>
      </div>
    </aside>
  </div>
}
