import { Trans } from 'react-i18next'
import { t } from '../../../shared/i18n'
import { formatDate, formatNumber } from '../../../shared/i18n/format'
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
import { RulesSettings, type RulesSettingsHandle } from './RulesSettings'
import { OPEN_ON_LAUNCH_OPTIONS } from '../uiLogic'
import { FontSettings } from '../settings/FontSettings'
import { LanguageSettings } from '../settings/LanguageSettings'
import { DisplaySettings } from '../settings/DisplaySettings'
import { useWindowState } from '../useScreenMode'
import { ScheduleSettingsFields } from '../schedule/ScheduleSettingsFields'
import { useBackdropDismiss } from '../useBackdropDismiss'
import { confirmDialog } from '../confirm'
import { VersionSettings } from '../help/VersionSettings'

const TIME: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: 'numeric', second: 'numeric' }
const DATE_TIME: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'numeric', day: 'numeric', ...TIME }

/** 공식 설치 안내 문서(설치 방법은 한울에 적지 않고 공식 문서를 따른다) */
const INSTALL_DOCS: Record<'claude' | 'codex', string> = {
  claude: 'https://code.claude.com/docs/en/setup',
  codex: 'https://developers.openai.com/codex/cli'
}

type AccountRow = ReturnType<IpcChannels['accounts.list']>[number]
type BusyWork = 'updating' | 'savingAlias' | 'browserLogin' | 'windowLogin' | 'loggingOut' | 'removingAccount' | 'readingUsage' | 'saving'
/** autoExcluded: 지금 대화가 자동 단독으로 바뀌어 이 계정이 빠진 이유(직접 제외 스위치와 따로) */
export function AccountCard({ row, refresh, autoExcluded }: { row: AccountRow; refresh: () => Promise<void>; autoExcluded?: string }) {
  const exclusion = teamExclusionDisplay(row.account.teamExcluded, autoExcluded)
  const [cliUpdate, setCliUpdate] = useState<CliUpdateResult | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [busy, setBusy] = useState<BusyWork | ''>('')
  const [error, setError] = useState('')
  // accounts.list에 맡은 일 기본 깊이가 아직 없으면 'AI 기본값 따름'으로 보여 준다
  const [effort, setEffort] = useState<string>(String((row.account as { workerEffort?: string }).workerEffort ?? 'default'))
  const [alias, setAlias] = useState(row.account.name)
  useEffect(() => setAlias(row.account.name), [row.account.name])
  const [usage, setUsage] = useState<Awaited<ReturnType<typeof api.invoke<'accounts.usage'>>> | null>(null)
  const [info, setInfo] = useState<LoginInfo | null>(null)
  const loadInfo = (refreshInfo: boolean) => api.invoke('accounts.loginInfo', row.account.id, refreshInfo).then(setInfo).catch(e => setError(errText(e)))
  useEffect(() => { if (row.installed) void loadInfo(false) }, [row.account.id, row.installed, row.login])
  async function run(kind: BusyWork, work: () => Promise<unknown>) {
    setBusy(kind); setError('')
    try { await work() } catch (e) { setError(errText(e)) } finally { setBusy('') }
  }
  const loginButton = <button disabled={!!busy || !row.installed} onClick={() => void run(row.account.provider === 'codex' ? 'browserLogin' : 'windowLogin', async () => { await api.invoke('accounts.login', row.account.id); await loadInfo(true); await refresh() })}>{t('settings:login')}</button>
  return <section className="settings-card fade-in">
    <div className="card-row"><button className="account-toggle" aria-expanded={expanded} onClick={() => setExpanded(open => !open)}><strong className="account-provider provider-mark" data-provider={row.account.provider}>{row.account.name}</strong>
      <span className={`badge ${row.login === 'ok' ? 'ok' : 'warn'}`}>{row.installed ? row.login === 'ok' ? t('settings:loggedIn') : row.login === 'unknown' ? t('ai:loginUnknown') : t('settings:loginRequired') : t('settings:notInstalled')}</span>
      {exclusion.label && <span className="badge">{exclusion.label}</span>}</button>
      {row.installed && row.login === 'logged_out' && loginButton}
      {busy === 'browserLogin' && <button onClick={() => void api.invoke('accounts.loginCancel', row.account.id).catch(e => setError(errText(e)))}>{t('settings:cancelLogin')}</button>}
    </div>
      {!row.installed && <p className="muted"><Trans t={t} i18nKey="settings:cliMissing" components={{ guide: <a href={INSTALL_DOCS[row.account.provider]} target="_blank" rel="noreferrer" /> }} /></p>}
    <div hidden={!expanded}>
      {row.installed && <div className="card-row">
        <span>{t('settings:cliVersion', { version: row.version ?? t('settings:versionUnknown') })}</span>
        {row.cliAutoUpdateDisabled || cliUpdate?.status === 'disabled' ? <span className="muted">{t('settings:autoUpdateOff')}</span> :
          <button disabled={!!busy} onClick={() => void run('updating', async () => {
            setCliUpdate(null)
            const result = await api.invoke('accounts.updateCli', row.account.id)
            setCliUpdate(result)
            if (result.status === 'done' || result.status === 'latest') await refresh()
          })}>{t('settings:update')}</button>}
        {cliUpdate?.status === 'done' && <span role="status">{t('settings:cliUpdated', { version: cliUpdate.version ?? '' })}</span>}
        {cliUpdate?.status === 'latest' && <span role="status">{t('settings:latest')}</span>}
        {cliUpdate?.status === 'error' && <span role="alert" className="error-text">{cliUpdate.message}</span>}
      </div>}
      {row.account.provider === 'claude' && row.isDefault && <ClaudeSdkStatus />}
      {row.installed && <div className="login-info" aria-label={t('settings:loginInfo')}>
        {!info ? <p className="muted small-text">{t('settings:readingLogin')}</p> : info.loggedIn ? <dl>
          {info.email && <><dt>{t('settings:account')}</dt><dd>{info.email}</dd></>}
          {info.plan && <><dt>{t('settings:plan')}</dt><dd>{info.plan}</dd></>}
          {info.method && <><dt>{t('settings:loginMethod')}</dt><dd>{info.method}</dd></>}
          {info.org && <><dt>{t('settings:organization')}</dt><dd>{info.org}</dd></>}
        </dl> : <p className="muted small-text">{info.loggedIn === null ? t('ai:loginUnknown') : t('settings:notLoggedIn')}{info.note ? ` (${info.note})` : ''}</p>}
        {info && <small className="muted">{row.isDefault ? t('settings:defaultLogin') : ''}{t('settings:checkedAt', { time: formatDate(info.checkedAt, TIME) })} <button className="link small" onClick={() => void loadInfo(true)}>{t('settings:checkAgain')}</button></small>}
      </div>}
      <div className="card-row">
        <label className="inline">{t('settings:alias')}{' '}<input aria-label={t('settings:accountAlias')} value={alias} maxLength={30} disabled={!!busy} onChange={e => setAlias(e.target.value)} /></label>
        <button disabled={!!busy || alias.trim() === row.account.name} onClick={() => void run('savingAlias', async () => { await api.invoke('accounts.rename', row.account.id, alias); await refresh() })}>{t('settings:saveAlias')}</button>
      </div>
      <div className="card-row">
        <button aria-expanded={showSettings} onClick={() => setShowSettings(show => !show)}>{t('settings:openProviderSettings', { name: row.account.provider === 'claude' ? 'Claude' : 'Codex' })}</button>
        {row.installed && row.login !== 'logged_out' && loginButton}
        <button disabled={!!busy || !row.installed || row.login !== 'ok'} title={row.isDefault ? t('settings:logoutDefaultHint') : t('settings:logoutHint')}
          onClick={() => void run('loggingOut', async () => { if (await api.invoke('accounts.logout', row.account.id)) { await loadInfo(true); await refresh() } })}>{t('settings:logout')}</button>
        {!row.isDefault && <button className="danger" disabled={!!busy} onClick={() => void run('removingAccount', async () => { if (await api.invoke('accounts.remove', row.account.id)) await refresh() })}>{t('settings:removeAccount')}</button>}
        <button disabled={!!busy || row.login !== 'ok'} onClick={() => void run('readingUsage', async () => setUsage(await api.invoke('accounts.usage', row.account.id, undefined, true)))}>{t('settings:checkUsage')}</button>
      </div>
      <div className="card-row">
        <span className="inline">{t('settings:workerModel')}{' '}<ModelSelect provider={row.account.provider} value={row.account.workerModel}
          disabled={!!busy || row.login !== 'ok'} onChange={model => void run('saving', async () => { await api.invoke('accounts.workerModel', row.account.id, model); await refresh() })} /></span>
        <label className="inline">{t('settings:workerEffort')}{' '}<EffortSelect provider={row.account.provider} model={row.account.workerModel} value={effort} disabled={!!busy || row.login !== 'ok'}
          onChange={v => { const before = effort; setEffort(v); void run('saving', async () => { try { await api.invoke('accounts.workerEffort', row.account.id, v) } catch (e) { setEffort(before); throw e } }) }} /></label>
      </div>
      <div className="card-row team-exclude">
        <label className="switch"><input type="checkbox" checked={exclusion.checked} disabled={exclusion.automatic || !!busy}
          onChange={e => { const v = e.target.checked; void run('saving', async () => { await api.invoke('accounts.teamExclude', row.account.id, v); await refresh() }) }} /><span className="switch-track" />{t('settings:excludeTeammate')}</label>
        {exclusion.label && <small className="team-excluded-state">{exclusion.label}</small>}
        <small className="muted">{t('settings:excludeHint')}</small>
      </div>
      <div className="card-row"><AccountPrivacySettings id={row.account.id} provider={row.account.provider} installed={row.installed} loggedIn={row.login === 'ok'} /></div>
      {showSettings && <div className="muted small-text">
        <p>{t('settings:configHint', { command: row.account.provider })}</p>
        {!row.isDefault && <p>{t('settings:configFolder', { variable: row.account.provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME', folder: row.account.home })}</p>}
      </div>}
      {usage && <div className="usage fade-in">{usage.unlimited && <p>{TEAM_LABELS.usageUnlimited}</p>}{usage.blocked && <p>{TEAM_LABELS.usageBlocked(usage.blocked.reason, usage.blocked.resetsAt ? formatDate(usage.blocked.resetsAt * 1000, DATE_TIME) : undefined)}</p>}{usage.windows.map(w => <p key={w.label}>{usageWindowKind(w) === 'five_hour' ? t('settings:fiveHours') : usageWindowKind(w) === 'seven_day' ? t('settings:weekly') : w.label}: <strong>{formatNumber(Math.round(w.percent * 10) / 10)}%</strong> · {t('settings:resetsAt', { time: w.resetsAt ? formatDate(w.resetsAt * 1000, DATE_TIME) : t('settings:unknown') })}</p>)}<small className="muted">{t('settings:checkedAt', { time: formatDate(usage.checkedAt, DATE_TIME) })}</small></div>}
    </div>
    {busy && <p role="status" className="muted"><span className="spinner" /> {t(`settings:${busy}`)}</p>}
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
  return <div aria-label={t('settings:claudeSdk')}>
    <div className="card-row"><span>{t('settings:claudeSdk')}</span>
      {status && <span className={`badge ${status.installed ? 'ok' : 'warn'}`}>{status.installed ? t('settings:installed') : t('settings:notInstalled')}</span>}
      {status && <small className="muted">{t('settings:sdkInfo', { version: status.version })}</small>}
      {status && !status.installed && <button disabled={busy} onClick={() => void install()}>{t('settings:install')}</button>}</div>
    {status && !status.installed && <p className="muted">{t('settings:sdkHint')}</p>}
    {busy && <p role="status" className="muted"><span className="spinner" /> {t('settings:installing')}</p>}
    {error && <p role="alert" className="error-text">{error}</p>}
  </div>
}

const GROUPS = [
  { label: 'hanulGroup', pages: ['general', 'display', 'mini', 'schedule', 'shortcuts'] },
  { label: 'aiGroup', pages: ['accounts', 'rules', 'connections', 'plugins'] }
] as const
type SettingsPage = typeof GROUPS[number]['pages'][number]

export function AccountsSettings({ project, onClose, onWorkspace, initialSection, advanced, mcpProjectId, mcpProvider, teamTarget }: {
  advanced?: boolean; mcpProjectId?: string; mcpProvider?: 'claude' | 'codex'
  /** 자동 제외(자동 단독 전환) 표시에 쓰는 지금 대화·리드. 없으면 직접 제외만 보인다 */
  teamTarget?: Parameters<IpcChannels['team.mode']>[0]
  initialSection?: SettingsPage; project: Project | null; onClose: () => void; onWorkspace?: (w: BasicWorkspace) => void
}) {
  const win = useWindowState()
  const [page, setPage] = useState<SettingsPage>(() => initialSection ?? 'general')
  const rulesSettings = useRef<RulesSettingsHandle>(null)
  const [rows, setRows] = useState<AccountRow[] | null>(null)
  const [items, setItems] = useState<ReturnType<IpcChannels['storage.preview']> | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [showStorageList, setShowStorageList] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [followUp, setFollowUp] = useState<FollowUpSettings | null>(null)
  const [alwaysAllowAddons, setAlwaysAllowAddons] = useState(false)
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
  const saveWindow = (saved: Promise<void>) => { setError(''); void saved.catch(e => setError(errText(e))) }
  const work = async (fn: () => Promise<unknown>) => { setError(''); setNote(''); try { await fn(); setNote(t('settings:completed')) } catch (e) { setError(errText(e)) } }
  const addAccount = async (provider: 'claude' | 'codex') => {
    const alias = newAlias.trim()
    if (!alias || adding) return
    setAdding(true); setError(''); setNote('')
    try {
      const accounts = await api.invoke('accounts.list')
      for (const row of accounts.filter(row => row.account.provider === provider && row.installed)) {
        const info = await api.invoke('accounts.loginInfo', row.account.id, true)
        if (!info.loggedIn || !info.subscription) continue
        const name = provider === 'claude' ? 'Claude' : 'Codex'
        console.info(`[진단] 계정 추가 ${provider} 약관 안내 표시`)
        const confirmed = await confirmDialog({
          title: t('settings:addAccount', { name }),
          message: t('settings:addAccountNotice', { name }),
          cancelLabel: t('common:cancel'), confirmLabel: t('settings:add'), danger: true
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
    if (page === 'rules' && rulesSettings.current) rulesSettings.current.leave(proceed)
    else proceed()
  }
  const pickPage = (next: SettingsPage) => {
    if (next !== page) leaveRules(() => setPage(next))
  }
  const close = () => leaveRules(() => { setClosing(true); window.setTimeout(onClose, 180) })
  const dismiss = useBackdropDismiss(close, { confirmTyped: false }) // 설정은 바꾸는 즉시 저장되는 창이라 닫을 때 묻지 않는다(Windows·VS Code 설정과 같음)
  useEffect(() => { if (initialSection) pickPage(initialSection) }, [initialSection])
  useEffect(() => {
    return api.onChatEvent(({ event }) => { if (event.t === 'refresh') void api.invoke('settings.codexFollowUp').then(setFollowUp).catch(e => setError(errText(e))); if (event.t === 'accountsChanged') void refresh().catch(e => setError(errText(e))) })
  }, [])
  useEffect(() => {
    void refresh().catch(e => { setRows([]); setError(errText(e)) })
    void api.invoke('settings.codexFollowUp').then(setFollowUp).catch(e => setError(errText(e)))
    void api.invoke('settings.alwaysAllowAddons').then(setAlwaysAllowAddons).catch(e => setError(errText(e)))
    void api.invoke('settings.notifications').then(setNotify).catch(e => setError(errText(e)))
    void api.invoke('basic.workspace').then(w => setWorkspace(w.path)).catch(e => setError(errText(e)))
    void api.invoke('storage.preview').then(setItems).catch(e => { setItems([]); setError(errText(e)) })
  }, [project?.id])
  // 본창 안 설정: 열려 있는 동안 제목줄 끌기를 끄고, 제목줄을 눌러도 닫는다(끌기 영역에서는 누르기 이벤트가 오지 않음)
  useEffect(() => {
    if (!advanced) return
    const release = holdTitleBar()
    const down = (e: PointerEvent) => { if ((e.target as Element | null)?.closest?.('.app-header')) dismiss.request() }
    window.addEventListener('pointerdown', down, true)
    return () => { release(); window.removeEventListener('pointerdown', down, true) }
  })
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) dismiss.request() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  })

  const status = <>{note && <p role="status" className="note-text">{note}</p>}{error && <p role="alert" className="error-text">{error}</p>}</>
  const codex = rows?.find(row => row.isDefault && row.account.provider === 'codex')

  return <div className={`panel-backdrop ${closing ? 'out' : ''}`} onInput={dismiss.backdrop.onInput} onMouseDown={dismiss.backdrop.onMouseDown} onClick={dismiss.backdrop.onClick}>
    <aside className={`settings-panel ${closing ? 'out' : ''}`} role="dialog" aria-modal="true" aria-label={t('common:settings')}>
      <div className="panel-head"><h2>{t('common:settings')}</h2><button className="icon-btn" aria-label={t('common:close')} title={t('settings:closeEsc')} onClick={close}>×</button></div>
      <div className="settings-layout">
      <nav className="settings-menu" aria-label={t('settings:pages')}>
        {GROUPS.map(group => <div key={group.label}>
          <div className="settings-group">{t(`settings:${group.label}`)}</div>
          {group.pages.map(name => <button key={name} aria-current={page === name ? 'page' : undefined}
            onClick={() => pickPage(name)}>{t(`settings:${name}Page`)}</button>)}
        </div>)}
      </nav>
      <div className="panel-body">
        {status}
        {page === 'general' && <VersionSettings />}
        <section hidden={page !== 'general'} className="settings-section">
          <h3>{t('settings:startupAndExit')}</h3>
          <div className="field">
            <label className="switch"><input type="checkbox" role="switch" checked={win.launchAtLogin} onChange={e => saveWindow(win.setLaunchAtLogin(e.target.checked))} /><span className="switch-track" />{t('settings:launchAtLogin')}</label>
            <p className="muted">{t('settings:launchHint')}</p></div>
          {win.launchAtLogin && <div className="field">
            <label className="switch"><input type="checkbox" role="switch" checked={win.loginShowMini} onChange={e => saveWindow(win.setLoginShowMini(e.target.checked))} /><span className="switch-track" />{t('settings:launchMini')}</label>
            <p className="muted">{t('settings:launchMiniHint')}</p></div>}
          <div className="field"><span>{t('settings:openOnLaunch')}</span>
            <div className="segmented wide" role="radiogroup" aria-label={t('settings:openOnLaunch')}>
              {OPEN_ON_LAUNCH_OPTIONS.map(o => <button key={o.value} role="radio" aria-checked={win.openOnLaunch === o.value} className={win.openOnLaunch === o.value ? 'on' : ''} onClick={() => saveWindow(win.setOpenOnLaunch(o.value))}>{o.label}</button>)}
            </div><p className="muted">{t('settings:openOnLaunchHint')}</p></div>
          <label className="field"><span>{t('settings:closeAction')}</span>
            <select aria-label={t('settings:closeAction')} value={win.closeAction} onChange={e => saveWindow(win.setCloseAction(e.target.value as CloseAction))}>
              <option value="tray">{t('settings:keepInTray')}</option><option value="quit">{t('settings:quit')}</option>
            </select><p className="muted">{t('settings:closeHint')}</p></label>
        </section>
        <LanguageSettings hidden={page !== 'general'} onError={setError} />
        <section hidden={page !== 'display'} id="set-display" className="settings-section">
          <h3>{t('settings:display')}</h3>
          <DisplaySettings onError={setError} />
        </section>
        <section hidden={page !== 'mini'} id="set-messenger" className="settings-section">
          <h3>{t('messenger:title')}</h3>
          {page === 'mini' && <MessengerSettingsFields onError={setError} />}
          <div className="field"><span>{t('settings:miniFolder')}</span>
            <p className="card-row"><span className="mono small-text" title={workspace ?? ''}>{workspace ?? t('settings:reading')}</span>
              <button className="small" onClick={() => void work(async () => { const w = await api.invoke('basic.changeWorkspace'); if (w) { setWorkspace(w.path); onWorkspace?.(w) } })}>{t('settings:change')}</button></p>
            <p className="muted">{t('settings:miniFolderHint')}</p></div>
        </section>
        {page === 'display' && <section id="set-fonts" className="settings-section"><h3>{t('settings:fonts')}</h3><FontSettings onError={setError} /></section>}
        {page === 'schedule' && <section className="settings-section"><ScheduleSettingsFields onError={setError} /></section>}
        {page === 'shortcuts' && <section id="set-shortcuts" className="settings-section"><h3>{t('settings:shortcutsPage')}</h3><ShortcutsSettings onError={setError} /></section>}
        <section hidden={page !== 'plugins'} id="set-plugins" className="settings-section"><h3>{t('settings:pluginsPage')}</h3>{page === 'plugins' && <PluginsPanel projectId={project?.id} />}</section>
        <section hidden={page !== 'connections'} id="set-mcp" className="settings-section">
          <h3>MCP</h3>
          {page === 'connections' && <McpSettings projectId={advanced ? mcpProjectId : project?.id} provider={advanced ? mcpProvider : undefined} onPlugins={() => pickPage('plugins')} />}
        </section>
        {page === 'connections' && <section id="set-connections" className="settings-section">
          <h3>{t('settings:codexConnection')}</h3>
          {rows === null ? <div className="skeleton-card" />
            : codex?.installed && codex.login === 'ok' ? <CodexConnectionsSettings />
              : <p className="muted">{codex?.installed ? t('settings:codexLoginRequired') : t('settings:codexMissing')}</p>}
        </section>}
        {page === 'connections' && followUp && followUp.modes.length > 0 && <section className="settings-section">
          <h3>{t('settings:codexChat')}</h3>
          <label className="field"><span>{t('settings:followUp')}</span>
            <select aria-label={t('settings:followUp')} value={followUp.modes.includes(followUp.mode) ? followUp.mode : followUp.modes.includes('steer') ? 'steer' : followUp.modes[0]}
              onChange={e => void api.invoke('settings.codexFollowUp', e.target.value as FollowUpMode).then(setFollowUp).catch(err => setError(errText(err)))}>
              {followUp.modes.map(mode => <option key={mode} value={mode}>{t(`settings:followUp_${mode}`)}</option>)}
            </select><p className="muted">{t('settings:followUpHint')}</p>
          </label>
        </section>}
        <section hidden={page !== 'accounts'} id="set-accounts" className="settings-section">
          <h3>{t('settings:accountsPage')}</h3>
          {rows === null && <div className="skeleton-card" />}
          {rows?.map(row => <AccountCard key={row.account.id} row={row} refresh={refresh} autoExcluded={autoExcluded[row.account.id]} />)}
          <label className="field"><span>{t('settings:newAlias')}</span><input aria-label={t('settings:newAlias')} value={newAlias} maxLength={30} disabled={adding} onChange={e => setNewAlias(e.target.value)} /></label>
          <div className="card-row">{(['claude', 'codex'] as const).map(provider => <button key={provider} disabled={!newAlias.trim() || adding || rows === null} onClick={() => void addAccount(provider)}>＋ {t('settings:addAccount', { name: provider === 'claude' ? 'Claude' : 'Codex' })}</button>)}</div>
        </section>
        <section hidden={page !== 'rules'} id="set-rules" className="settings-section">
          <h3>{t('settings:rules')}</h3>
          <RulesSettings signedIn={!!rows?.some(row => row.login === 'ok')} ref={rulesSettings} project={project} leadProvider={mcpProvider} />
        </section>
        <section hidden={page !== 'rules'} id="set-permissions" className="settings-section">
          <h3>{t('settings:permissions')}</h3>
          {rows === null && <div className="skeleton-card" />}
          {rows?.map(row => <div key={row.account.id} className="settings-card"><strong>{row.account.name}</strong><AccountPermissions id={row.account.id} provider={row.account.provider} /></div>)}
          <div className="settings-card">
            <label className="switch"><input type="checkbox" role="switch" checked={alwaysAllowAddons} onChange={e => {
              const v = e.target.checked
              setAlwaysAllowAddons(v)
              void api.invoke('settings.setAlwaysAllowAddons', v).catch(err => { setAlwaysAllowAddons(!v); setError(errText(err)) })
            }} /><span className="switch-track" />{t('settings:alwaysAllowAddons')}</label>
            <p className="muted">{t('settings:alwaysAllowAddonsHint')}</p>
          </div>
          {page === 'rules' && <BrowserSites onError={setError} />}
        </section>
        <section hidden={page !== 'schedule'} id="set-notifications" className="settings-section">
          <h3>{t('settings:notifications')}</h3>
          <label className="switch"><input type="checkbox" checked={notify} onChange={e => { const v = e.target.checked; setNotify(v); void api.invoke('settings.setNotifications', v).catch(err => { setNotify(!v); setError(errText(err)) }) }} /><span className="switch-track" />{t('settings:windowsNotifications')}</label>
        </section>
        <section hidden={page !== 'general'} id="set-storage" className="settings-section">
          <h3>{t('settings:storage')}</h3>
          {items === null ? <div className="skeleton-lines"><span /><span /></div> : <>
            <p><Trans t={t} i18nKey="settings:sessionFiles" count={items.length} values={{ size: formatSize(items.reduce((sum, i) => sum + i.bytes, 0)) }} components={{ strong: <strong /> }} /></p>
            <p className="muted">{t('settings:storageHint')}</p>
            {items.length > 0 && <button aria-expanded={showStorageList} onClick={() => setShowStorageList(v => !v)}>{showStorageList ? t('settings:closeList') : t('settings:chooseSessions')}</button>}
            {showStorageList && items.length > 0 && <>
              <div className="card-row">
                <button onClick={() => setSelected(selected.length === items.length ? [] : items.map(item => item.sessionId))}>{selected.length === items.length ? t('settings:deselectAll') : t('settings:selectAll')}</button>
                <button disabled={!selected.length} onClick={() => void work(async () => { await api.invoke('storage.clean', selected); setItems(await api.invoke('storage.preview')); setSelected([]) })}>{t('settings:cleanSessions')}</button>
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
