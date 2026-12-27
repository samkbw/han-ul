import { t } from '../../../shared/i18n'
// 일반 모드 대화창 칸: 대화 메뉴에서 한울 채팅 ⇄ CLI 화면(리드 AI의 원래 프로그램)을 바꾼다.
// 한울 채팅으로 돌아오면 CLI를 끈다(답하는 중이면 "답이 끝나면 끄기 / 지금 끄기"). 들어갈 때 "지금 대화 이어서 열기 / 새로 열기"를 고른다.
// CLI 화면에서도 리드를 바꿀 수 있다: CLI를 끄고, 평소처럼 리드를 바꾼 뒤, 새 리드 세션으로 CLI를 다시 연다.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { CliMode, CliOpened, Conversation, PermissionPopup, Provider } from '@shared/ipc-types'
import { api, errText } from '../api'
import { forgetTerminal, watchTerminals } from '../terminalBus'
import { canWaitForAnswer, returnAction, type CliState } from '../cliClose'
import { TeamStrip } from './TeamStrip'
import { providerLabel } from '../team'
import { XtermView } from './XtermView'
import { AdvancedChat, WorkerViewBar } from './WorkerTabs'
import { useLeadTransitions } from '../leadTransitions'
import { LeadTransitionLabel } from './LeadTransitionStatus'
import { useMenuDismiss } from '../useMenuDismiss'
import { hasDesktopLink } from '@shared/desktopLink'
import { ConversationRenameDialog } from './ConversationRow'
import { ConversationTabActions, ConversationTabs, type ConversationTab } from './ConversationTabs'
import { sameListedSession, useListedConversation } from './SessionPicker'
import { PermissionDialog } from './PermissionDialog'
import { closeConversationTab } from '../conversationTabClose'

interface ChatColumnProps {
  open: boolean
  conversation: Conversation | null; projectId: string | null; provider: Provider | null
  children: (headerActions: ReactNode) => ReactNode; onError: (message: string) => void
  onCliResume: (conversation: Conversation, tabId: string, previousConversationId?: string) => void
  tabs: readonly ConversationTab[]; selectedTabId: string; selectedViewKey: string
  waitingPermissions: ReadonlySet<string>; sendingDrafts: ReadonlySet<string>; permission: PermissionPopup | null
  onSelectTab: (id: string) => void; onNewTab: () => void; onCloseTab: (id: string) => Promise<boolean>
  onComplete: (conversation: Conversation) => void
}

interface CliView {
  viewKey?: string
  tabId: string
  conversation: Conversation | null
  provider: Provider | null
}

export function ChatColumn({ open, conversation, projectId, provider, children, onError, onCliResume,
  tabs, selectedTabId, selectedViewKey, waitingPermissions, sendingDrafts, permission, onSelectTab, onNewTab, onCloseTab, onComplete }: ChatColumnProps) {
  const [renaming, setRenaming] = useState<Conversation | null>(null)
  const [cliViews, setCliViews] = useState(() => new Map<string, CliView>())
  const cliTerminals = useRef(new Map<string, string>()).current
  const closingTabs = useRef(new Set<string>()).current
  const transitions = useLeadTransitions()
  const selectedView = { viewKey: selectedViewKey, tabId: selectedTabId, conversation, provider }
  const attached = [...cliViews].find(([, view]) => conversation && view.conversation && sameListedSession(view.conversation, conversation))
  const sameView = [...cliViews].find(([, view]) => view.viewKey === selectedViewKey)
  let visibleKey = attached?.[0] ?? sameView?.[0] ?? selectedViewKey
  if (!attached && !sameView) {
    while (cliViews.has(visibleKey)) visibleKey += '-chat'
  }
  const views = new Map(cliViews).set(visibleKey, selectedView)
  const requestCloseTab = async (tabId: string) => {
    const tab = tabs.find(candidate => candidate.id === tabId)
    if (!tab || closingTabs.has(tabId)) return
    closingTabs.add(tabId)
    const started = performance.now()
    try {
      const terminalIds: string[] = []
      for (const [key, view] of views) {
        const terminalId = cliTerminals.get(key)
        if (!terminalId) continue
        const sameSession = view.conversation && tab.conversation && sameListedSession(view.conversation, tab.conversation)
        const sameDraft = !view.conversation && !tab.conversation && view.tabId === tabId
        const matches = key === visibleKey ? tabId === selectedTabId : sameSession || sameDraft
        if (matches) terminalIds.push(terminalId)
      }
      const active = tab.active || sendingDrafts.has(tabId) || (!!tab.conversation && transitions.has(tab.conversation.id))
      await closeConversationTab(tabId, active, terminalIds, id => api.invoke('cli.state', id), onCloseTab)
    } catch (error) {
      console.error(`[대화 탭] 닫기 오류 id=${tabId} ${Math.round(performance.now() - started)}ms`, error)
      onError(t('chat:closeTabFailed', { error: errText(error) }))
    } finally { closingTabs.delete(tabId) }
  }
  return <div id="advanced-ai-panel" className="chat-column" hidden={!open}>
    <ConversationTabs tabs={tabs} selectedTabId={selectedTabId}
      onSelectTab={onSelectTab} onNewTab={onNewTab} waitingPermissions={waitingPermissions}
      onCloseTab={id => void requestCloseTab(id)} onRename={setRenaming} onComplete={onComplete} />
    {renaming && <ConversationRenameDialog key={JSON.stringify([renaming.leadAccountId, renaming.id])} item={renaming}
      onClose={() => setRenaming(null)} onError={onError} />}
    {[...views].map(([key, view]) => {
      const attachedConversation = view.conversation
      const attachedTab = attachedConversation && tabs.find(tab => tab.conversation && sameListedSession(tab.conversation, attachedConversation))
      const tabId = attachedTab?.id ?? view.tabId
      return <ChatColumnView key={key} conversation={view.conversation} provider={view.provider}
        projectId={projectId} visible={key === visibleKey}
        viewKey={key} cliTerminals={cliTerminals} onError={onError} onRename={setRenaming}
        onCloseTab={() => void requestCloseTab(selectedTabId)}
        onCliResume={(next, previousId) => onCliResume(next, tabId, previousId)}
        retain={() => setCliViews(current => current.has(key) ? current : new Map(current).set(key, view))}
        retarget={next => setCliViews(current => current.has(key)
          ? new Map(current).set(key, { ...view, tabId, viewKey: undefined, conversation: next, provider: next.provider ?? view.provider }) : current)}
        release={() => setCliViews(current => {
          if (!current.has(key)) return current
          const next = new Map(current)
          next.delete(key)
          return next
        })}>{children}</ChatColumnView>
    })}
    {permission && <PermissionDialog key={permission.id} request={permission} visible={open} />}
  </div>
}

// 화면에서 탭을 바꾸거나 닫아도 연결된 CLI가 끝날 때까지 같은 터미널을 유지한다.
function ChatColumnView({ conversation, projectId, provider, visible, viewKey, cliTerminals, children, onError, onCliResume,
  onRename, onCloseTab, retain, retarget, release }: Pick<ChatColumnProps, 'conversation' | 'projectId' | 'provider' | 'children' | 'onError'> & {
  visible: boolean
  viewKey: string
  cliTerminals: Map<string, string>
  onCliResume: (conversation: Conversation, previousConversationId?: string) => void
  onRename: (conversation: Conversation) => void
  onCloseTab: () => void
  retain: () => void
  retarget: (conversation: Conversation) => void
  release: () => void
}) {
  const [view, setView] = useState<'chat' | 'cli'>('chat')
  const [cli, setCli] = useState<CliOpened | null>(null)
  const terminalId = cli?.terminalId
  useLayoutEffect(() => {
    if (!terminalId) return
    cliTerminals.set(viewKey, terminalId)
    return () => { cliTerminals.delete(viewKey) }
  }, [cliTerminals, viewKey, terminalId])
  const [menuOpen, setMenuOpen] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const listed = useListedConversation(conversation?.projectId, conversation?.id, conversation?.leadAccountId)
  const closeMenu = () => { setMenuOpen(false); setChoosing(false) }
  useMenuDismiss(menuOpen, closeMenu, '.chat-header-menu')
  const [opening, setOpening] = useState(false)
  const [asking, setAsking] = useState<CliState | false>(false)
  const [switching, setSwitching] = useState(false)
  const transitions = useLeadTransitions()
  const transition = conversation ? transitions.get(conversation.id) : undefined
  const transitioning = !!transition
  const [waiting, setWaiting] = useState(false)
  const [closing, setClosing] = useState(false)
  const waitTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const pendingClose = useRef<Promise<void> | null>(null)
  const mounted = useRef(true)
  const viewedConversation = useRef(conversation?.id)
  viewedConversation.current = conversation?.id
  const lifecycle = useRef({ onCliResume, retarget, release, conversation })
  lifecycle.current = { onCliResume, retarget, release, conversation }
  // 이 칸이 없어지면(프로젝트·모드 바꾸기) CLI 프로세스도 끝낸다
  const cliRef = useRef(cli)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (waitTimer.current) clearInterval(waitTimer.current)
      waitTimer.current = null
      const c = cliRef.current
      if (c) void api.invoke('terminal.close', c.terminalId).catch(e => console.error('[CLI] 닫기 오류', e)).finally(() => forgetTerminal(c.terminalId))
    }
  }, [])
  useEffect(() => api.onTerminal(event => {
    if (event.exit !== undefined && event.terminalId === cliRef.current?.terminalId) {
      forgetTerminal(event.terminalId); cliRef.current = null; setCli(null); setView('chat')
      if (!pendingClose.current) lifecycle.current.release()
    }
  }), [])
  useEffect(() => api.onChatEvent(({ event }) => {
    const current = lifecycle.current.conversation
    if (event.t === 'rekeyed' && current && event.from === (cliRef.current?.conversationId ?? current.id)) {
      if (cliRef.current) {
        const resumed = { ...cliRef.current, conversationId: event.to }
        cliRef.current = resumed
        setCli(resumed)
      }
      lifecycle.current.retarget({ ...current, id: event.to, leadAccountId: event.accountId, provider: event.provider })
    }
    if (event.t !== 'cliResumed' || event.terminalId !== cliRef.current?.terminalId) return
    const previousId = cliRef.current.conversationId
    const resumed = { ...cliRef.current, conversationId: event.conversation.id }
    cliRef.current = resumed
    setCli(resumed)
    lifecycle.current.retarget(event.conversation)
    lifecycle.current.onCliResume(event.conversation, previousId)
  }), [])
  useEffect(() => { if (!visible) closeMenu() }, [visible])
  const open = async (mode: CliMode, as: Provider | null = provider, conversationId = conversation?.id) => {
    if (!projectId || !as) return
    retain()
    closeMenu(); setOpening(true)
    const started = performance.now()
    try {
      watchTerminals()
      const opened = await api.invoke('cli.open', { projectId, provider: as, mode, ...(conversationId ? { conversationId } : {}) })
      if (!mounted.current) {
        try { await api.invoke('terminal.close', opened.terminalId) }
        finally { forgetTerminal(opened.terminalId) }
        return
      }
      cliRef.current = opened
      setCli(opened); setView('cli')
      console.info(`[CLI] ${opened.provider} ${mode} 열기 ${Math.round(performance.now() - started)}ms (팀 도구 ${opened.bridge ? '연결' : '없음'})`)
    } catch (e) {
      console.error('[CLI] 열기 오류', e)
      if (mounted.current) { release(); onError(t('chat:openCliFailed', { error: errText(e) })) }
    }
    finally { if (mounted.current) setOpening(false) }
  }
  // CLI 프로세스를 끈다. 끝나면 본체가 세션을 다시 읽어(leaveCli) 채팅에 CLI에서 한 대화가 보인다.
  const close = async () => {
    if (pendingClose.current) return pendingClose.current
    const c = cliRef.current
    if (waitTimer.current) { clearInterval(waitTimer.current); waitTimer.current = null }
    setAsking(false); setWaiting(false)
    if (!c) return
    const id = c.terminalId
    console.info(`[CLI] 닫기 ${id}`)
    setClosing(true)
    pendingClose.current = api.invoke('terminal.close', id).then(() => {
      forgetTerminal(id)
      cliRef.current = null
      setCli(null); setView('chat')
    }).finally(() => {
      pendingClose.current = null
      setClosing(false)
    })
    return pendingClose.current
  }
  const finishClose = () => {
    void close().then(release).catch(e => { console.error('[CLI] 닫기 오류', e); onError(t('chat:closeCliFailed', { error: errText(e) })) })
  }
  const closeWhenQuiet = () => {
    const c = cliRef.current
    if (!c || waitTimer.current) return
    setAsking(false); setWaiting(true)
    console.info(`[CLI] 답이 끝나면 끄기 ${c.terminalId}`)
    const timer = setInterval(() => {
      void api.invoke('cli.state', c.terminalId).then(state => {
        if (waitTimer.current === timer && state === 'idle') finishClose()
      }).catch(() => undefined)
    }, 500)
    waitTimer.current = timer
  }
  const backToChat = async () => {
    if (!cli) { setView('chat'); return }
    const state = await api.invoke('cli.state', cli.terminalId).catch(() => 'unknown' as const)
    if (cliRef.current?.terminalId !== cli.terminalId || pendingClose.current || waitTimer.current) return
    const action = returnAction(state)
    console.info(`[CLI] 한울 채팅으로 전환: 상태 ${state} → ${action === 'ask' ? '끄기 선택' : '바로 끄기'}`)
    if (action === 'ask') setAsking(state); else finishClose()
  }
  const changeLead = async (next: Provider, accountId?: string) => {
    if (!conversation || switching || transitioning) return
    const started = performance.now()
    console.info(`[CLI] 리드 바꾸기 시작 ${accountId ?? next}`)
    setSwitching(true)
    try {
      await close()
      if (!mounted.current) return
      const result = await api.invoke('chat.switchLead', conversation.id, next, 'default', accountId, true)
      if (!mounted.current || !result) return
      if (viewedConversation.current !== conversation.id && viewedConversation.current !== result) return
      console.info(`[CLI] 리드 바꾸기 완료 ${Math.round(performance.now() - started)}ms — CLI 다시 열기`)
      await open('resume', next, result)
    } catch (e) {
      console.error('[CLI] 리드 바꾸기 오류', e)
      if (mounted.current) { if (!cliRef.current) release(); onError(t('chat:changeLeadFailed', { error: errText(e) })) }
    }
    finally { if (mounted.current) setSwitching(false) }
  }
  const toggle = () => {
    if (view === 'cli') { closeMenu(); void backToChat(); return }
    if (cli) { setView('cli'); return }
    setChoosing(c => !c)
  }
  const appProvider = conversation?.provider ?? provider // 지금 대화의 AI(없으면 새 대화 AI)
  const menu = <div className="chat-header-menu">
    <button type="button" className="icon-btn" aria-label={t('chat:conversationMenu')} title={t('chat:conversationMenu')} aria-expanded={menuOpen}
      onClick={() => { if (menuOpen) closeMenu(); else setMenuOpen(true) }}>⋯</button>
    {menuOpen && <div className="chat-header-pop" role="group" aria-label={t('chat:conversationMenu')}>
      {!choosing && <ConversationTabActions conversation={listed ?? conversation} onRename={onRename}
        onClose={onCloseTab} closeMenu={closeMenu} />}
      {!choosing && <button className="ghost small cli-toggle" disabled={opening || closing || waiting || switching || transitioning || (!cli && (!projectId || !provider))}
        onClick={toggle}>{view === 'cli' ? t('chat:switchToChat') : t('chat:switchToCli')}</button>}
      {choosing && !cli && <div className="cli-choice-options" role="dialog" aria-label={t('chat:openCli')}>
        {conversation && !(listed ?? conversation).archived && <button title={t('chat:resumeCliHint')} onClick={() => void open('resume')}>{t('chat:resumeInCli')}</button>}
        <button onClick={() => void open('new')}>{t('chat:openFresh')}</button>
        <button className="ghost" onClick={closeMenu}>{t('common:cancel')}</button>
      </div>}
      {!choosing && hasDesktopLink(appProvider) && projectId && <button className="ghost small" title={t('chat:openDesktopHint')} onClick={() => {
        closeMenu()
        const started = performance.now()
        void api.invoke('app.openDesktop', projectId, appProvider!).then(r => {
          console.info(`[앱에서 열기] ${appProvider} ${r.opened ? '열림' : '없음'} ${Math.round(performance.now() - started)}ms`)
          if (r.notice) onError(r.notice)
        }).catch(e => { console.error('[앱에서 열기] 오류', e); onError(t('chat:openAppFailed', { error: errText(e) })) })
      }}>{t('chat:openInApp')}</button>}
    </div>}
  </div>
  return <div className="conversation-view" hidden={!visible}>
    {cli && view === 'cli' && <WorkerViewBar>
      <span className="chat-title cli-info" title={cli.bridge ? t('chat:cliTools') : t('chat:cliNoTools')}>
        {providerLabel(cli.provider)} CLI · {cli.mode === 'resume' ? t('chat:continued') : t('chat:newSession')}{cli.bridge ? ` · ${t('chat:toolsConnected')}` : ''}
      </span>
      {conversation && cli.mode === 'resume' && <div className="worker-view-team" hidden={transitioning}>
        <TeamStrip combined conversationId={conversation.id} lead={{ provider: cli.provider, model: 'default', accountId: conversation.leadAccountId }} disabled={switching || transitioning || opening || closing || waiting} refreshKey={cli.terminalId} onError={onError} onChangeLead={(p, account) => void changeLead(p, account?.accountId)} />
      </div>}
      {transition && <LeadTransitionLabel transition={transition} />}
      {visible && menu}
    </WorkerViewBar>}
    {(opening || closing || asking || waiting) && <div className="cli-banner">
      {opening && <span role="status">{t('chat:openingCli')}</span>}
      {closing && <span role="status">{t('chat:closingCli')}</span>}
      {asking && <div className="cli-stop-choice" role="dialog" aria-label={t('chat:stopCli')}>
        <span className="muted small">{asking === 'busy' ? t('chat:cliBusy') : cli?.provider === 'codex' ? t('chat:codexUnknown') : t('chat:claudeUnknown')}</span>
        {asking === 'unknown' && cli?.provider === 'codex' && <span className="muted small">{t('chat:codexHooks')}</span>}
        {canWaitForAnswer(asking) && <button className="small" onClick={closeWhenQuiet}>{t('chat:closeAfterReply')}</button>}
        <button className="small" onClick={finishClose}>{t('chat:closeNow')}</button>
      </div>}
      {waiting && <div className="cli-stop-choice">
        <span className="muted small">{t('chat:closingAfterReply')}</span>
        <button className="small" onClick={finishClose}>{t('chat:closeNow')}</button>
      </div>}
    </div>}
    {visible && <div className="chat-column-body" style={{ display: view === 'chat' ? undefined : 'none' }}><AdvancedChat.Provider value>{children(view === 'chat' ? menu : null)}</AdvancedChat.Provider></div>}
    {cli && <div className="cli-view" style={{ display: view === 'cli' ? undefined : 'none' }}>
      <XtermView terminalId={cli.terminalId} visible={visible && view === 'cli'} onExit={() => {
        if (cliRef.current?.terminalId === cli.terminalId) finishClose()
      }} />
    </div>}
  </div>
}
