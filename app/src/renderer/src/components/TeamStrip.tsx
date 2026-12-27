import { formatDate } from '../../../shared/i18n/format'
import { t } from '../../../shared/i18n'
// 기본은 팀과 리드 버튼, 고급은 버튼 하나. 모두 같은 팀원 창을 연다.
// 팀에 마우스를 올리거나 누르면 AI 팀 목록(계정별 별칭·이메일·사용량과 초기화까지 남은 시간·지금 하는 일·리드 전환).
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { workActivityLabel, type ChatEvent, type Provider, type TeamMember, type TeamModeInfo } from '@shared/ipc-types'
import { comparisonWindow, usageGroup, usageWindowKind, windowPeriod } from '@shared/usageWindows'
import { api, errText } from '../api'
import { ACTIVITY_LABEL, providerLabel, teamStrip, usageWindows } from '../team'
import { TeamLimitPrompt } from './TeamLimitPrompt'
import { TEAM_LABELS } from '../teamLabels'
import { useMenuDismiss } from '../useMenuDismiss'

import { useProviderStatuses } from '../useProviderStatus'
import './teamStrip.css'

// 팝업은 누른 버튼 바로 아래에 버튼 왼쪽에 맞춰 열고, 창 밖으로 나가면 창 안으로 당긴다.
function useAnchoredPop(anchor: HTMLElement | null, open: boolean) {
  const pop = useRef<HTMLDivElement>(null)
  const [style, setStyle] = useState<CSSProperties>({ visibility: 'hidden' })
  useLayoutEffect(() => {
    if (!open || !anchor) { setStyle({ visibility: 'hidden' }); return }
    const place = () => {
      const a = anchor.getBoundingClientRect(), w = pop.current?.offsetWidth ?? 0, h = pop.current?.offsetHeight ?? 0, m = 8
      const left = Math.max(m, Math.min(a.left, window.innerWidth - w - m))
      const below = a.bottom + 4
      const top = below + h + m <= window.innerHeight ? below : Math.max(m, window.innerHeight - h - m)
      setStyle({ position: 'fixed', top, left, right: 'auto' })
    }
    place()
    const ro = new ResizeObserver(place)
    if (pop.current) ro.observe(pop.current)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { ro.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [anchor, open])
  return { ref: pop, style }
}

/** 7일 창 사용량이 경고 기준 이상인지. 고르기에는 쓰지 않는다 */
export function weeklyWarn(usage: TeamMember['usage'] | undefined, weeklyWarnPercent: number | undefined): boolean {
  if (weeklyWarnPercent === undefined) return false
  const week = usage?.windows.find(w => usageWindowKind(w) === 'seven_day')
  return !!week && week.percent >= weeklyWarnPercent
}

/** 무료 묶음(5시간 창 없음) 계정의 비교 창 기간과 사용 순서. 유료 계정이나 사용량 모름이면 undefined */
export function freeAccountNote(usage: TeamMember['usage'] | undefined, freeAccountsFirst: boolean | undefined): string | undefined {
  if (!usage?.windows.length || freeAccountsFirst === undefined || usageGroup(usage.windows) !== 'free') return undefined
  const window = comparisonWindow(usage.windows), period = window && windowPeriod(window)
  return [period && t('ai:period', { period: period }), freeAccountsFirst ? t('ai:beforePaid') : t('ai:afterPaid')].filter(Boolean).join(' · ')
}

function AccountUsage({ member, now, loading, warnPercent, freeFirst, unlimitedFirst }: { member?: TeamMember; now: number; loading: boolean; warnPercent?: number; freeFirst?: boolean; unlimitedFirst?: boolean }) {
  const windows = usageWindows(member?.usage, now)
  const { unlimited, blocked } = member?.usage ?? {}
  const freeNote = unlimited ? unlimitedFirst === undefined ? undefined : unlimitedFirst ? t('ai:beforeSubscription') : t('ai:afterSubscription') : freeAccountNote(member?.usage, freeFirst)
  return <span className="team-usage">
    {windows.length ? windows.map(({ text, title }, index) => <span key={index} title={title}>{text}</span>)
      : <span>{loading ? TEAM_LABELS.usageLoading : unlimited ? TEAM_LABELS.usageUnlimited : TEAM_LABELS.usageUnknown}</span>}
    {blocked && <span className="team-weekly-warn">{TEAM_LABELS.usageBlocked(blocked.reason, blocked.resetsAt ? formatDate(blocked.resetsAt * 1000, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }) : undefined)}</span>}
    {freeNote && <span className="team-free-note">{freeNote}</span>}
    {warnPercent !== undefined && weeklyWarn(member?.usage, warnPercent) && <span className="team-weekly-warn" title={t('ai:weeklyTitle', { percent: warnPercent })}>{t('ai:weeklyWarning')}</span>}
  </span>
}

export function teamExclusionDisplay(direct: boolean | undefined, autoExcluded?: string) {
  const automatic = !direct && !!autoExcluded
  return {
    checked: !!direct || automatic,
    automatic,
    label: automatic ? t('ai:automatic', { reason: autoExcluded }) : TEAM_LABELS.excludedState(direct, undefined),
  }
}

export function TeamStrip({ lead, conversationId, onChangeLead, disabled, refreshKey, onError, onMode, combined = false }: {
  lead: { provider: Provider; model: string; accountId?: string | null } | null
  /** 단독/오케스트라 판단에 쓰는 대화(대화마다 팀 계속 쓰기가 저장된다). 새 대화면 없음 */
  conversationId?: string
  /** 대화가 있으면 바꾸기 창, 새 대화면 바로 적용한다. */
  onChangeLead: (provider: Provider, account?: Pick<TeamMember, 'accountId' | 'name'>) => void
  onMode?: (mode: TeamModeInfo | null) => void
  combined?: boolean; disabled?: boolean; refreshKey?: unknown; onError: (message: string) => void
}) {
  const statuses = useProviderStatuses()
  const checking = !statuses.length || statuses.some(s => s.provider === lead?.provider && s.checking)
  const [members, setMembers] = useState<TeamMember[] | null>(null)
  const [open, setOpen] = useState<'team' | null>(null)
  const [pinned, setPinned] = useState(false)
  const loading = useRef(new Set<string>())
  const [pending, setPending] = useState<string[]>([])
  const [savingExcluded, setSavingExcluded] = useState<string[]>([])
  const [now, setNow] = useState(Date.now)
  const [warnPercent, setWarnPercent] = useState<number>()
  const [freeFirst, setFreeFirst] = useState<boolean>()
  const [unlimitedFirst, setUnlimitedFirst] = useState<boolean>()
  useEffect(() => {
    if (open !== 'team') return
    void api.invoke('rules.getWorker').then(r => { setWarnPercent(r.weeklyWarnPercent); setFreeFirst(r.freeAccountsFirst); setUnlimitedFirst(r.unlimitedAccountsFirst) }).catch(e => console.warn('[team] worker rules', e))
  }, [open])
  const [accountsVersion, setAccountsVersion] = useState(0)
  const generation = useRef(0)
  const liveActivity = useRef<Map<string, Extract<ChatEvent['event'], { t: 'teamActivity' }>> | undefined>(undefined)
  const withActivity = (member: TeamMember, event?: Extract<ChatEvent['event'], { t: 'teamActivity' }>): TeamMember =>
    event ? { ...member, activity: event.status, workActivity: event.activity } : member
  const load = async (withInfo: boolean) => {
    const request = ++generation.current
    const activity = liveActivity.current = new Map()
    const started = performance.now()
    try {
      const list = await api.invoke('team.status', withInfo)
      if (request !== generation.current) return
      setMembers(list.map(member => withActivity(member, activity.get(member.accountId))))
      console.info(`[팀] ${list.length}명 ${Math.round(performance.now() - started)}ms`)
      const loadedAt = Date.now()
      for (const m of list.filter(m => !m.usage || (withInfo && m.usage.windows.some(w => w.resetsAt && w.resetsAt * 1000 <= loadedAt)))) {
        if (loading.current.has(m.accountId)) continue
        loading.current.add(m.accountId)
        setPending([...loading.current])
        void api.invoke('accounts.usage', m.accountId, conversationId).then(usage => setMembers(cur => cur?.map(x =>
          x.accountId === m.accountId && (x.usage?.checkedAt ?? 0) <= usage.checkedAt ? { ...x, usage } : x) ?? cur))
          .catch(e => console.warn('[팀] 사용량', m.accountId, errText(e)))
          .finally(() => { loading.current.delete(m.accountId); setPending([...loading.current]) })
      }
    } catch (e) { if (request === generation.current) { console.error('[팀] 읽기 오류', e); onError(TEAM_LABELS.readError(errText(e))) } }
    finally { if (liveActivity.current === activity) liveActivity.current = undefined }
  }
  const showTeam = open === 'team'
  const [modeState, setMode] = useState<{ target: string; value: TeamModeInfo } | null>(null)
  const modeTarget = conversationId ?? `draft:${lead?.accountId ?? lead?.provider ?? ''}`
  const mode = modeState?.target === modeTarget ? modeState.value : null
  useLayoutEffect(() => { onMode?.(mode) }, [mode, onMode])
  const [savingKeep, setSavingKeep] = useState<string[]>([])
  const modeRequest = useRef(0)
  const loadMode = () => {
    const request = ++modeRequest.current
    void api.invoke('team.mode', { ...(conversationId ? { conversationId } : {}), accountId: lead?.accountId ?? null, ...(lead ? { provider: lead.provider } : {}) })
      .then(m => { if (request === modeRequest.current) setMode({ target: modeTarget, value: m }) })
      .catch(e => console.warn('[팀] 단독 판단', errText(e)))
  }
  useEffect(loadMode, [conversationId, lead?.accountId, lead?.provider, refreshKey, statuses, showTeam, accountsVersion])
  // 메인에서 판단을 끝낸 모드를 모든 창에서 같은 값으로 표시한다.
  useEffect(() => api.onChatEvent(({ conversationId: id, event }) => {
    if (id !== modeTarget) return
    if (event.t === 'teamModeChanged') {
      modeRequest.current++
      setMode({ target: modeTarget, value: event.mode })
    }
  }), [modeTarget])
  useEffect(() => {
    void load(showTeam)
    return () => { generation.current++ }
  }, [refreshKey, statuses, showTeam, accountsVersion])
  useEffect(() => api.onChatEvent(({ event }) => {
    if (event.t === 'accountsChanged') setAccountsVersion(v => v + 1)
    if (event.t === 'teamActivity') {
      liveActivity.current?.set(event.accountId, event)
      setMembers(current => current?.map(member => member.accountId === event.accountId ? withActivity(member, event) : member) ?? current)
    }
  }), [])
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])
  useMenuDismiss(open !== null, () => { setOpen(null); setPinned(false) }, '.team-strip')
  const [teamBtn, setTeamBtn] = useState<HTMLButtonElement | null>(null)
  const teamPop = useAnchoredPop(teamBtn, open === 'team')
  const base = teamStrip(members ?? [], lead)
  // 팀원에서 제외된 계정(직접·자동 단독 전환)은 팀원 수에서 뺀다(리드는 그대로)
  const strip = { ...base, count: (members ?? []).filter(m => !(m.teamExcluded || mode?.autoExcluded?.[m.accountId]) || m.accountId === base.leadAccountId).length }
  const leadName = lead && (members?.find(member => member.accountId === strip.leadAccountId)?.name || providerLabel(lead.provider))
  const choose = (account: TeamMember) => { setOpen(null); setPinned(false); onChangeLead(account.provider, account) }
  const exclude = async (accountId: string, excluded: boolean) => {
    setSavingExcluded(ids => [...ids, accountId])
    try {
      await api.invoke('accounts.teamExclude', accountId, excluded)
      setMembers(current => current?.map(member => member.accountId === accountId ? { ...member, teamExcluded: excluded } : member) ?? current)
      loadMode()
    } catch (error) { onError(errText(error)) }
    finally { setSavingExcluded(ids => ids.filter(id => id !== accountId)) }
  }
  const changeKeep = async (keep: boolean) => {
    if (!conversationId) return
    const request = ++modeRequest.current
    setSavingKeep(ids => [...ids, conversationId])
    try {
      const value = await api.invoke('team.setKeep', conversationId, keep)
      if (request === modeRequest.current) setMode({ target: modeTarget, value })
    } catch (error) { onError(errText(error)) }
    finally { setSavingKeep(ids => ids.filter(id => id !== conversationId)) }
  }
  const modeLabel = mode?.phase === 'waiting' ? t('ai:teamLimitWaiting') : mode?.solo ? TEAM_LABELS.solo : null
  const usage = (member?: TeamMember, warn = false) => <AccountUsage member={member} now={now} loading={!!member && pending.includes(member.accountId)} warnPercent={warn ? warnPercent : undefined} freeFirst={warn ? freeFirst : undefined} unlimitedFirst={warn ? unlimitedFirst : undefined} />
  return <><div className="team-strip" onMouseLeave={() => { if (!combined && !pinned && open === 'team') setOpen(null) }}>
    {combined ? <button ref={setTeamBtn} type="button" className="team-lead team-combined ghost small provider-mark"
      data-provider={lead?.provider} aria-haspopup="dialog" aria-expanded={showTeam} title={t('ai:teamStatus')}
      onClick={() => setOpen(showTeam ? null : 'team')}>
      <span className="team-combined-count">{modeLabel ?? t('ai:teammates', { total: members ? strip.count : '…' })}</span>
      <span className="team-combined-lead" title={leadName ?? undefined}>({checking ? TEAM_LABELS.checking : leadName ? t('ai:leadName', { name: leadName }) : strip.lead})</span>
      <span className="team-combined-caret" aria-hidden="true">▾</span>
    </button> : <>
    <button ref={setTeamBtn} type="button" className="team-name ghost small" aria-haspopup="dialog" aria-expanded={open === 'team'} title={TEAM_LABELS.showTeam}
      onMouseEnter={() => { if (!open) setOpen('team') }} onClick={() => { setPinned(p => open === 'team' ? !p : true); setOpen('team') }}>
      {modeLabel ?? TEAM_LABELS.connected(members ? strip.count : null)}
    </button>
    <button type="button" className="team-lead ghost small provider-mark" data-provider={lead?.provider} aria-haspopup="dialog" aria-expanded={showTeam}
      title={TEAM_LABELS.changeLead} onClick={() => { setPinned(!pinned); setOpen(pinned ? null : 'team') }}>
      {checking ? TEAM_LABELS.checking : strip.lead} <span aria-hidden="true">▾</span>
    </button>
    </>}
    {open === 'team' && <div ref={teamPop.ref} style={teamPop.style} className="team-pop" role="dialog" aria-label={combined ? t('ai:leadAndTeam') : TEAM_LABELS.teamDialog}>
      <strong>{t('ai:teamMembers')}{members && ` ${strip.count}`}</strong>
      {mode?.solo && <p className="team-solo-reason muted small-text">{TEAM_LABELS.soloReason(mode.reasons)}</p>}
      <label className={`switch team-keep${mode?.stoppedByUsage ? ' team-keep-attention' : ''}`}
        title={TEAM_LABELS.keepTeamTitle(mode?.teammateStopPercent)}>
        <input type="checkbox" role="switch" checked={mode?.keep ?? false}
          disabled={!conversationId || !mode || savingKeep.includes(conversationId)}
          onChange={e => void changeKeep(e.target.checked)} />
        <span className="switch-track" />{TEAM_LABELS.keepTeam(mode?.teammateStopPercent)}
      </label>
      {!members && <div className="skeleton-lines"><span /><span /></div>}
      {members && !members.length && <p className="muted">{TEAM_LABELS.noAccounts}</p>}
      {members?.map(m => {
        const exclusion = teamExclusionDisplay(m.teamExcluded, mode?.autoExcluded?.[m.accountId])
        return <div className="team-member" key={m.accountId}>
          <div className="team-member-head provider-mark" data-provider={m.provider}><strong>{m.name}</strong>{m.accountId === strip.leadAccountId && <span className="badge ok">{TEAM_LABELS.leadBadge}</span>}
            <span className={`badge activity-${m.activity}`}>{workActivityLabel(m.workActivity) ?? ACTIVITY_LABEL[m.activity]}</span></div>
          {usage(m, true)}
          <div className="muted small-text">{m.email ?? TEAM_LABELS.noEmail}{(m.plan ?? m.usage?.plan) ? ` · ${m.plan ?? m.usage?.plan}` : ''}</div>
          <div className="team-member-actions">
            <label className="switch"><input type="checkbox" role="switch" aria-label={t('ai:excludeMember', { name: m.name })}
              checked={exclusion.checked} disabled={exclusion.automatic || savingExcluded.includes(m.accountId)}
              onChange={e => void exclude(m.accountId, e.target.checked)} /><span className="switch-track" />{TEAM_LABELS.teamExcluded}</label>
            {!exclusion.automatic && exclusion.label && <small className="team-excluded-state muted">{exclusion.label}</small>}
            {m.accountId !== strip.leadAccountId && <button type="button" className="ghost small" disabled={disabled}
              aria-label={t('ai:makeMemberLead', { name: m.name })} onClick={() => choose(m)}>{TEAM_LABELS.makeLead}</button>}
          </div>
          {exclusion.automatic && <div className="team-auto-exclusion muted small-text">{exclusion.label}</div>}
        </div>
      })}
    </div>}
  </div>
  {!onMode && conversationId && mode?.limit && <TeamLimitPrompt key={conversationId}
    conversationId={conversationId} limit={mode.limit} percent={mode.teammateStopPercent} />}
  </>
}
