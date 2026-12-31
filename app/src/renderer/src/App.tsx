import { StartWork } from './schedule/WorkActions'
import { RemainingWork, WorkHint } from './messenger/WorkList'
// 화면 배치: 머리줄 + (미니 창) 메신저 / (본창) 왼쪽 칸 | 가운데 편집기 | 오른쪽 대화창 / (방 창) 메신저 방 하나
// 본창은 VS Code처럼 프로젝트 하나를 연다(머리줄 이름 ▾).
import { t as translate } from '../../shared/i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BasicWorkspace, Conversation, IpcChannels, OpenConversationEvent, OpenPathRequest, Project, Provider, TabPermissionState } from '@shared/ipc-types'
import type { AddonInput } from '@shared/addons'
import { api, errText } from './api'
import { UpdateWindow } from './update/UpdateNotice'
import { ChatPanel, type ChatDraft } from './components/ChatPanel'
import { ConversationLinkScope } from './components/LinkMenu'
import { CloseDialog } from './components/CloseDialog'
import { ConversationList } from './components/ConversationList'
import { updateListedTitle } from './components/SessionPicker'
import { Workspace } from './workspace/Workspace'
import { OpenCodePreview } from './preview/HtmlBlockPreview'
import { FILE_PREVIEW_ID, type CodePreview } from './preview/files'
import { useFileWorkspace } from './workspace/useFileWorkspace'
import { activeWorkspacePath } from './workspace/activeFile'
import { useFollow } from './follow/useFollow'
import { ResultDiff, useFollowDiff, workingDiffTab } from './follow/diffTabs'
import { FollowGit, turnListRequests, type FollowGitLink } from './follow/gitLink'
import { SidePanel } from './components/SidePanel'
import { readSidebarView, saveSidebarView, SidebarToggle, type SidebarView } from './components/SidebarTabs'
import { useSidebar } from './useSidebar'
import { MenuBar, ProjectTitle } from './components/MenuBar'
import { useClosePreparation } from './workspace/useClosePreparation'
import { useFileModels } from './workspace/fileModels'
import { PermissionDialog } from './components/PermissionDialog'
import { ConfirmDialog } from './components/ConfirmDialog'
import { SavedAddonPage } from './addons/requests'
import { UiSlot } from './addons'
import { FirstRun, needsRules } from './components/FirstRun'
import { AccountsSettings } from './components/AccountsSettings'
import { showWindow, useWindowState } from './useScreenMode'
import { useMiniConversation } from './useMiniConversation'
import { MessengerList, type MessengerView, type MessengerTab } from './messenger/Messenger'
import { useMessengerSettings } from './messenger/useMessenger'
import { roomForCreated, useRoom } from './messenger/useRoom'
import { openRoomWindow } from './messenger/roomActions'
import type { MessengerAlert, MessengerRoom } from '@shared/messenger'
import type { MiniToolPanel } from './schedule/MiniSchedule'
import { miniSendTarget } from './miniConversation'
import './miniMode.css'
import { useTheme } from './theme'
import { FrameHeader, Header } from './components/Header'
import { MiniEditor } from './components/MiniEditor'
import { CloneDialog } from './components/CloneDialog'
import { usePanes } from './usePanes'
import { PaneHandle } from './components/PaneHandle'
import { CenterArea } from './components/CenterArea'
import { ChatColumn } from './components/ChatColumn'
import { lazyOnce, openRecent, pickLead, removeRecent } from './uiLogic'

import { useShortcut } from './shortcuts'
import { useEditorChords } from './shortcutsEditor'
import { visibleEditorTab } from './workspace/activeFile'
import { fileModelId } from './workspace/types'
import { QuickOpen } from './components/QuickOpen'
import { useProviderStatuses } from './useProviderStatus'
import { useChatTabs } from './useChatTabs'
import type { ChatTab } from '@shared/chatTabs'
import { ChatComposerBuffer } from './chatComposerBuffer'
import { useProjectTasks } from './useProjectTasks'
import { ProjectTaskPicker } from './components/ProjectTaskPicker'

type Lead = { provider: Provider; model: string; accountId?: string }
const emptyChatTab: ChatTab = { id: 'empty', conversation: null, active: false, unread: 0 }

/** 새 창(같은 한울 안). via: 로그용 */
function openWindow(via: string): void {
  const started = performance.now()
  console.info(`[창] 새 창 시작 (${via})`)
  api.invoke('window.new').then(() => console.info(`[창] 새 창 완료 ${Math.round(performance.now() - started)}ms`))
    .catch(e => console.error(`[창] 새 창 실패: ${errText(e)}`))
}

/** roomOnly: 메신저 방 하나만 보이는 방 창(방 메뉴 [새 창으로 열기]) */
export function App(props: { roomOnly?: string } = {}) {
  return <WorkspaceApp {...props} />
}

function WorkspaceApp({ roomOnly }: { roomOnly?: string }) {
  const statuses = useProviderStatuses()
  const win = useWindowState()
  useTheme() // 저장된 테마를 시작 때 적용
  const advanced = win.mode === 'advanced'
  const [screenRendered, setScreenRendered] = useState(false)
  // 배정된 화면과 창 상태가 DOM에 반영되고 한 프레임 그려진 다음 첫 표시를 요청한다.
  useEffect(() => {
    if (!win.ready) return
    let paint = 0
    const frame = requestAnimationFrame(() => {
      paint = requestAnimationFrame(() => {
        void api.windowRendered().then(() => setScreenRendered(true)).catch(e => console.error('[창] 화면 준비 알리기 실패', errText(e)))
      })
    })
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(paint) }
  }, [win.ready])
  const [error, setError] = useState<string | null>(null)
  const onError = useCallback((msg: string) => setError(msg), [])
  const [notice, setNotice] = useState<string | null>(null)
  useEffect(() => api.onBrowser(event => { if (event.type === 'resultNotice') setNotice(event.message) }), [])
  const [recent, setRecent] = useState<Project[] | null>(null)
  const [selected, setSelected] = useState<Project | null>(null)
  const [singleConversation, setConversation] = useState<Conversation | null>(null)
  const { state: chatTabs, restore: restoreChatTabs, change: changeChatTabs, rekey: rekeyChatTabs, restoreError: chatTabsRestoreError } = useChatTabs(onError)
  const selectedChatTab = chatTabs?.tabs.find(tab => tab.id === chatTabs.selectedTabId) ?? emptyChatTab
  const conversation = advanced ? selectedChatTab.conversation : singleConversation
  const [tabPermissions, setTabPermissions] = useState<TabPermissionState>()
  useEffect(() => {
    if (!advanced) { setTabPermissions(undefined); return }
    let alive = true
    let receivedEvent = false
    const off = api.onTabPermission(state => { receivedEvent = true; setTabPermissions(state) })
    void api.invoke('permission.tabs').then(state => {
      if (alive && !receivedEvent) setTabPermissions(state)
    }).catch(e => { if (alive) console.error('[권한] 탭 요청 읽기 오류', errText(e)) })
    return () => { alive = false; off() }
  }, [advanced])
  const waitingPermissions = useMemo(() => new Set(tabPermissions?.waiting), [tabPermissions?.waiting])
  const selectedPermission = conversation && tabPermissions?.conversationId === conversation.id ? tabPermissions.request : null
  const composerBuffers = useRef(new Map<string, ChatComposerBuffer>())
  const mini = useMiniConversation()
  // 이 창이 보이는 대화를 메인에 알린다(그 대화를 보고 있으면 알림을 띄우지 않음)
  useEffect(() => { api.invoke('window.viewing', conversation?.id ?? null).catch(e => console.error('[알림] 보는 대화 알리기 실패', errText(e))) }, [conversation?.id])
  const [miniSending, setMiniSending] = useState(false)
  const [miniPending, setMiniPending] = useState<{ text: string; send: boolean; make?: boolean } | null>(null)
  // 대화 번호 = 리드 세션 id라 첫 턴·리드 바꾸기 뒤 번호가 바뀐다: 화면은 같은 채로(처음 번호를 열쇠로) 번호만 바꾼다
  const firstRunDone = useRef(false) // 다른 창에서 첫 실행 안내를 끝냄
  const viewKeys = useRef(new Map<string, string>())
  const nextViewKey = useRef(0)
  const viewKey = (id: string) => viewKeys.current.get(id) ?? id
  const draftPanelKeys = useRef(new Map<string, string>())
  const [draftPanelNumber, setDraftPanelNumber] = useState(0)
  const draftPanelKey = advanced ? `draft-${selectedChatTab.id}` : `empty-${win.mode}-${draftPanelNumber}`
  const chatPanelKey = (id: string) => draftPanelKeys.current.get(viewKey(id)) ?? viewKey(id)
  useEffect(() => api.onChatEvent(({ event, conversationId, projectId }) => {
    if (event.t === 'firstRunDone') { firstRunDone.current = true; setFirstRun(null); return }
    if (event.t === 'titleChanged') {
      if (projectId) updateListedTitle(projectId, conversationId, event.accountId, event.title)
      setConversation(c => c?.id === conversationId && c.leadAccountId === event.accountId ? { ...c, title: event.title } : c)
      return
    }
    if (event.t !== 'rekeyed') return
    viewKeys.current.set(event.to, viewKey(event.from))
    if (event.handoff) viewKeys.current.set(event.from, `former-session-${++nextViewKey.current}`)
    console.info(`[대화] 번호 바뀜 ${event.from} -> ${event.to}`)
    const rekey = (c: Conversation | null) => c?.id === event.from ? { ...c, id: event.to, leadAccountId: event.accountId, provider: event.provider } : c
    if (event.handoff) rekeyChatTabs(event)
    setConversation(rekey)
    setMessengerRoom(room => room?.conversationId === event.from ? { ...room, conversationId: event.to } : room)
  }), [rekeyChatTabs])
  const [restoring, setRestoring] = useState<string | null>(null) // 일반 모드: 마지막 대화를 읽는 프로젝트 id(그동안 새 대화 화면을 보이지 않는다)
  const restoreSeq = useRef(0)
  const [sideView, setSideView] = useState(readSidebarView)
  const [runningWorkerConversation, setRunningWorkerConversation] = useState<string | null>(null)
  const [multi, setMulti] = useState<string | null>(null) // 여러 프로젝트 안내를 보일 프로젝트 id
  const dismissed = useRef(new Set<string>())
  const [workspace, setWorkspace] = useState<BasicWorkspace | null>(null)
  const [homeWorkspace, setHomeWorkspace] = useState<BasicWorkspace | null>(null)
  const selectionSeq = useRef(0)
  const draftProject = advanced && selected ? (selected.missing ? null : selected.id) : (advanced ? homeWorkspace : workspace)?.projectId ?? null
  const [lead, setLead] = useState<Lead | null | undefined>(undefined) // undefined = 읽는 중, null = 연결된 AI 없음
  const miniWarm = useRef<{ key: string; result: Promise<{ draftId: string; ready: boolean } | null> } | null>(null)
  const miniSettings = useMessengerSettings(onError)
  const fixedLead = miniSettings?.useLast === false ? miniSettings.leadAccount : undefined
  const fixedStatus = fixedLead === undefined ? null : statuses.map(s => [s.provider, s.installed, s.login].join()).join()
  const miniLeadRequest = useRef<Promise<Lead | null> | null>(null)
  const miniOpenedAt = useRef(0)
  const [draftLeads, setDraftLeads] = useState<ReadonlyMap<string, Lead>>(new Map())
  const [sendingDrafts, setSendingDrafts] = useState<ReadonlySet<string>>(new Set())
  const currentLead = (advanced && !conversation ? draftLeads.get(selectedChatTab.id) : undefined) ?? lead
  const previousChatTabs = useRef(chatTabs)
  useEffect(() => {
    const previous = previousChatTabs.current
    previousChatTabs.current = chatTabs
    if (!previous || !chatTabs || previous.projectId !== chatTabs.projectId) return
    const draftIds = (tabs: ChatTab[]) => tabs.flatMap(tab => tab.draftId ? [tab.id, tab.draftId] : [tab.id])
    const kept = new Set(draftIds(chatTabs.tabs))
    const closed = draftIds(previous.tabs).filter(id => !kept.has(id))
    closed.forEach(id => composerBuffers.current.delete(id))
    if (closed.some(id => draftLeads.has(id))) setDraftLeads(current => {
      const remaining = new Map(current)
      closed.forEach(id => remaining.delete(id))
      return remaining
    })
  }, [chatTabs, draftLeads])
  const [settings, setSettings] = useState<'general' | 'shortcuts' | null>(null)
  const openSettings = () => { console.info('[설정] 열기'); setSettings('general') }
  const [firstRun, setFirstRun] = useState<ReturnType<IpcChannels['rules.get']> | null>(null)
  const closeSettings = () => {
    setFirstRun(null)
    setSettings(null)
    if (conversation || (!advanced && fixedLead !== undefined)) return
    void Promise.all([api.invoke('ai.status'), advanced ? null : api.invoke('basic.lastLead')])
      .then(([statuses, last]) => setLead(current => pickLead(statuses, current ?? last)))
      .catch(e => setError(errText(e)))
  }
  const [cloning, setCloning] = useState(false)
  const [miniOpen, setMiniOpen] = useState(false)
  const [miniToolPanel, setMiniToolPanel] = useState<MiniToolPanel>(null)
  const [room, setRoom] = useState<MessengerView>('list')
  const [scheduleStart, setScheduleStart] = useState<{ roomId: string; conversationId: string; text: string }>()
  const [messengerRoom, setMessengerRoom] = useState<MessengerRoom | null>(null)
  // 첫 답장 전에는 방별로, 이후에는 번호가 바뀌어도 유지되는 화면 키로 구분한다.
  const conversationKey = (project: string, id: string) => JSON.stringify([project, 'chat', viewKey(id)])
  // 새 대화가 실제 대화가 되면 쓰던 글도 그 대화로 옮긴다. 그 대화를 이미 열어 글 자리가 있으면 덮지 않고 새 대화에 남긴다
  const moveDraft = (key: string, c: Conversation): boolean => {
    const target = conversationKey(c.projectId, c.id)
    if (composerBuffers.current.has(target)) return false
    const buffer = composerBuffers.current.get(key)
    if (buffer) { composerBuffers.current.delete(key); composerBuffers.current.set(target, buffer) }
    return true
  }
  // startWith로 시작한 새 대화의 글 자리 번호(null = [새 대화] 자리). [새 대화]에 쓰다 만 글과 섞이지 않게 시작할 때마다 새로 만든다
  const [startDraft, setStartDraft] = useState<number | null>(null)
  const startDraftSeq = useRef(0)
  /** [새 대화]가 열 자리: 거기 쓰다 만 글이 있으면 그 자리, 없으면 보내지 못하고 남은 가장 오래된 시작 자리. 빈 시작 자리는 지운다 */
  const nextNewDraft = (): number | null => {
    const written = (buffer?: ChatComposerBuffer) => {
      const fields = buffer?.read()
      return !!fields && (!!fields.input.trim() || !!fields.attachments.length || fields.making !== null || !!fields.leadUsagePrompt || fields.sending)
    }
    const left: number[] = []
    for (const [key, buffer] of composerBuffers.current) {
      if (!draftProject || !key.startsWith(JSON.stringify([draftProject, 'start']).slice(0, -1) + ',')) continue
      if (written(buffer)) left.push(JSON.parse(key)[2])
      else composerBuffers.current.delete(key)
    }
    return written(composerBuffers.current.get(JSON.stringify([draftProject, 'draft', null]))) ? null : left[0] ?? null
  }
  const composerKey = conversation ? conversationKey(conversation.projectId, conversation.id)
    : advanced ? (selectedChatTab === emptyChatTab ? null : selectedChatTab.id)
    : draftProject && JSON.stringify(startDraft !== null && !messengerRoom ? [draftProject, 'start', startDraft] : [draftProject, 'draft', messengerRoom?.id ?? null])
  const composerBuffer = useMemo(() => {
    const id = composerKey
    if (!id) return undefined
    const existing = composerBuffers.current.get(id)
    if (existing) return existing
    const buffer = new ChatComposerBuffer()
    composerBuffers.current.set(id, buffer)
    return buffer
  }, [composerKey])
  const [messengerTab, setMessengerTab] = useState<MessengerTab>('chat')
  const [requestedScheduleNotice, setRequestedScheduleNotice] = useState<{ key: string }>()
  useEffect(() => api.onOpenScheduleNotice(key => {
    console.info(`[일정] 알림 펼침 수신 key=${key}`)
    setRequestedScheduleNotice({ key })
  }), [])
  const [terminalOpen, setTerminalOpen] = useState(false)
  const toggleTerminal = useCallback((source: string) => {
    setTerminalOpen(open => {
      console.info(`[터미널] ${open ? '숨기기' : '보이기'} (${source})`)
      return !open
    })
  }, [])
  useShortcut('newWindow', () => openWindow('단축키'))
  useShortcut('terminal', () => toggleTerminal('단축키'), advanced && !!selected && !selected.missing)
  const [quickOpen, setQuickOpen] = useState(false)
  useEffect(() => { void api.invoke('rules.get').then(async rules => {
    if (rules.asked) return
    if (needsRules(rules) || !(await api.invoke('accounts.list')).some(row => row.login === 'ok')) { if (!firstRunDone.current) setFirstRun(rules) }
  }).catch(e => setError(errText(e))) }, [])
  const fileModels = useFileModels(onError, advanced, roomOnly)
  const revealEditor = useRef<() => void>(() => undefined)
  const workspaceInteraction = useRef<Pick<ReturnType<typeof useFollow>, 'canFollow' | 'enabled'> | null>(null)
  const advancedTabs = useFileWorkspace(advanced ? draftProject : null, onError, fileModels, () => revealEditor.current(), workspaceInteraction, fileModels.restore)
  useClosePreparation(fileModels, advancedTabs.closing, advancedTabs.confirm, onError)
  const followProject = advanced && selected && !selected.missing ? selected.id : null
  const sidebar = useSidebar(advanced)
  const [chatOpen, setChatOpen] = useState(() => {
    try { return localStorage.getItem('hanul.chatCollapsed') !== 'true' }
    catch (error) { console.error('[AI 창] 상태 읽기 실패', error); return true }
  })
  const toggleChat = () => {
    setChatOpen(!chatOpen)
    try {
      localStorage.setItem('hanul.chatCollapsed', String(chatOpen))
      console.info(`[AI 창] ${chatOpen ? '접기' : '열기'} 저장 완료`)
    } catch (error) { console.error('[AI 창] 상태 저장 실패', error) }
  }
  const follow = useFollow(advancedTabs, followProject, undefined, undefined, viewKey, sidebar.open && sideView === 'git', true)
  revealEditor.current = follow.revealEditor
  workspaceInteraction.current = follow
  const openCodePreview = useCallback((preview: CodePreview) => {
    advancedTabs.previewCode(preview)
    revealEditor.current()
  }, [advancedTabs.previewCode])
  const followGit: FollowGitLink | undefined = advancedTabs.ready ? {
    groups: follow.groups, turnCounts: follow.turnCounts,
    pickTurn: (path, groupId) => follow.pickTurn.current(path, groupId),
    pickGit: follow.enabled ? (request, path, label) => follow.pickGit.current(request, path, label) : undefined
  } : undefined
  const t = advanced ? advancedTabs : fileModels
  const closeDialog = advancedTabs.pendingClose ? advancedTabs : fileModels
  useEffect(() => {
    if (advanced || !draftProject) return
    let alive = true
    void fileModels.restore(draftProject, () => alive).then(({ recovered }) => {
      if (alive && recovered.length) { fileModels.setActiveId(recovered[0].id); setMiniOpen(true) }
    }).catch(error => onError(errText(error)))
    return () => { alive = false }
  }, [advanced, draftProject, fileModels.restore, onError])
  const tabsRef = useRef(t)
  tabsRef.current = t
  const explorerProject = advanced && selected && !selected.missing ? selected : null
  const tasks = useProjectTasks(explorerProject?.id, () => setTerminalOpen(true), onError)
  useShortcut('build', () => { void tasks.open('build') }, !!explorerProject)
  const [git, setGit] = useState<{ project: Project; marks?: ReadonlyMap<string, string>; branch?: ReturnType<IpcChannels['git.status']>['branch']; error?: string }>()
  const refreshGit = useRef<() => void>(() => undefined)
  useEffect(() => {
    if (!explorerProject) { setGit(undefined); return }
    let request = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      const current = ++request
      clearTimeout(timer)
      timer = setTimeout(() => {
        void api.invoke('git.status', explorerProject.id).then(({ branch, marks }) => {
          if (request === current) setGit({ project: explorerProject, marks: new Map(marks), branch })
        }).catch(error => {
          if (request === current) setGit({ project: explorerProject, error: translate('workspace:gitStatusFailed', { error: errText(error) }) })
        })
      }, 180)
    }
    refreshGit.current = load
    const off = api.onFsChanged(event => { if (event.projectId === explorerProject.id) load() })
    window.addEventListener('focus', load)
    load()
    return () => {
      request++
      clearTimeout(timer)
      off()
      window.removeEventListener('focus', load)
      refreshGit.current = () => undefined
    }
  }, [explorerProject])

  const moveExplorerEntry = async (projectId: string, rel: string, dir: string) => {
    const affected = () => tabsRef.current.tabs.filter(tab => tab.projectId === projectId && !tab.outside &&
      (tab.relPath === rel || tab.relPath.startsWith(`${rel}/`)))
    if (affected().some(tab => tab.dirty)) throw new Error(translate('workspace:saveBeforeMove'))
    const next = await api.invoke('fs.move', projectId, rel, dir)
    if (next !== rel) advancedTabs.removeFiles(affected().filter(tab => !tab.dirty).map(tab => tab.id))
    refreshGit.current()
    return next
  }

  /** 다른 프로젝트의 저장된 탭은 닫는다. 저장 안 한 탭이 있으면 false(전환하지 않음) */
  const leaveTabs = useCallback((keep: string | null, strict: boolean): boolean => {
    const others = tabsRef.current.tabs.filter(x => x.projectId !== keep)
    if (strict && others.some(x => x.dirty)) { onError(translate('workspace:unsavedFiles')); return false }
    others.filter(x => !x.dirty).forEach(x => tabsRef.current.dispose(x.id))
    return true
  }, [onError])

  /** 일반 모드: 프로젝트 또는 홈 폴더로 전환한다. 다른 창이 이미 연 프로젝트면 그 창을 앞으로 가져온다. */
  const select = useCallback(async (p: Project | null, strict = true, knownHome?: BasicWorkspace): Promise<boolean> => {
    const selection = ++selectionSeq.current
    const home = p ? null : knownHome ?? await api.invoke('basic.workspace', 'home').catch(e => {
      onError(translate('workspace:homeFailed', { error: errText(e) }))
      return null
    })
    if (selection !== selectionSeq.current) return false
    const restoreProjectId = p && !p.missing ? p.id : null
    const projectId = restoreProjectId ?? home?.projectId ?? null
    if (strict && tabsRef.current.tabs.some(x => x.projectId !== projectId && x.dirty)) return leaveTabs(projectId, strict)
    const claimed = await api.invoke('window.setProject', projectId, !!p && !p.missing).catch(e => { onError(translate('workspace:projectFailed', { error: errText(e) })); return false })
    if (selection !== selectionSeq.current) return false
    if (!claimed) { console.info(`[창] ${p?.name} 은(는) 다른 창에 열려 있어 그 창으로 이동`); return false }
    if (!leaveTabs(projectId, strict)) return false
    setSelected(p)
    setHomeWorkspace(home)
    setMulti(null)
    const seq = ++restoreSeq.current
    setRestoring(projectId)
    const restored = restoreChatTabs(projectId, !!restoreProjectId)
    api.invoke('fs.watch', p?.missing ? null : p?.id ?? null).catch((e) => onError(translate('workspace:watchFailed', { error: errText(e) })))
    if (p) {
      api.invoke('projects.touch', p.id).then(tp => setRecent(rs => openRecent(rs ?? [], tp))).catch(() => undefined)
      api.invoke('projects.inspect', p.id).then(r => { if (r.multiProject && !dismissed.current.has(p.id)) setMulti(p.id) }).catch(() => undefined)
    }
    await restored
    if (seq === restoreSeq.current) setRestoring(null)
    return selection === selectionSeq.current
  }, [leaveTabs, onError, restoreChatTabs])

  /** 사용자가 대화를 고름·만듦·새 대화(null). 일반 모드는 프로젝트의 마지막 대화로 저장(새 대화면 지움) */
  const pick = useCallback(async (c: Conversation | null, beforeShow?: () => void): Promise<boolean> => {
    if (advanced) {
      beforeShow?.()
      setChatOpen(true)
      return changeChatTabs({ type: 'open', conversation: c }, c?.projectId)
    }
    const seq = ++restoreSeq.current
    setRestoring(null)
    const projectId = c?.projectId
    try {
      if (projectId) await api.invoke('conversations.setLast', projectId, c?.id ?? null)
      if (seq !== restoreSeq.current) return false
      beforeShow?.()
      setConversation(c)
      return true
    } catch (e) {
      if (seq === restoreSeq.current) onError(errText(e))
      return false
    }
  }, [advanced, changeChatTabs, onError])

  /** 첫 메시지까지 되돌린 글로 새 대화를 연다. 이 탭에 쓰다 만 새 대화 글이 있으면 덮지 않게 새 탭에 연다 */
  const openRewound = () => {
    const kept = selectedChatTab.draftId ? composerBuffers.current.get(selectedChatTab.draftId)?.read() : undefined
    void changeChatTabs({ type: 'open', conversation: null, ...((kept?.input || kept?.attachments.length) && { newTab: true }) })
  }
  const openMiniConversation = async (c: Conversation, target?: MessengerRoom) => {
    const started = performance.now()
    const seq = ++restoreSeq.current
    console.info('[미니] 대화 열기 시작')
    const destination = target ?? (await api.invoke('messenger.rooms', c.projectId)).find(room => room.conversationId === c.id) ?? null
    if (seq !== restoreSeq.current) return false
    if (await pick(c, () => { setMessengerRoom(destination); setStartDraft(null) })) {
      mini.open(); setRoom('chat')
      console.info(`[미니] 대화 열기 완료 ${Math.round(performance.now() - started)}ms`)
      return true
    }
    console.info(`[미니] 대화 열기 중단 ${Math.round(performance.now() - started)}ms`)
    return false
  }
  const newMiniConversation = () => { mini.reset(); setMiniPending(null); setMessengerRoom(null); setStartDraft(nextNewDraft()); setRoom('chat'); void pick(null) }
  /** 메신저 방 열기: 대화가 있으면 그 대화, 없으면(답장 전 일정 방) 새 대화 준비 */
  const openMessengerRoom = (target: MessengerRoom, c: Conversation | null) => {
    console.info(`[메신저] 방 열기 room=${target.id} kind=${target.kind}`)
    if (c) void openMiniConversation(c, target)
    else { newMiniConversation(); setMessengerRoom(target) }
  }

  // 모드에 들어갈 때: 일반 모드는 최근 목록과 마지막 프로젝트, 미니 모드는 작업 폴더의 새 대화
  useEffect(() => {
    if (!win.ready) return
    let alive = true
    const started = performance.now()
    restoreSeq.current++; setRestoring(null)
    setConversation(null)
    mini.reset(); setRoom('list'); setMessengerRoom(null); setMiniPending(null)
    if (advanced) {
      setLead(undefined)
      // 일반 모드도 대화를 고르지 않았으면 바로 입력해 새 대화를 시작한다(리드는 마지막에 쓴 것)
      void Promise.all([api.invoke('ai.status'), api.invoke('basic.lastLead')]).then(([s, last]) => { if (alive) setLead(pickLead(s, last)) })
        .catch(e => { if (alive) { setLead(null); onError(translate('workspace:leadFailed', { error: errText(e) })) } })
      void Promise.all([api.invoke('projects.list'), api.invoke('projects.last')]).then(([ps, last]) => {
        if (!alive) return
        console.info(`[화면] 최근 프로젝트 ${ps.length}개, 마지막 ${last ? '있음' : '없음'} ${Math.round(performance.now() - started)}ms`)
        setRecent(ps)
        void select(last, false)
      }).catch(e => { if (alive) { setRecent([]); onError(translate('workspace:projectListFailed', { error: errText(e) })) } })
    } else {
      miniOpenedAt.current = started
      void restoreChatTabs(null, false)
      setSelected(null); setMulti(null); setHomeWorkspace(null)
      setLead(undefined)
      void api.invoke('fs.watch', null).catch(() => undefined)
      void api.invoke('basic.workspace').then(w => {
        if (!alive) return
        leaveTabs(w.projectId, false)
        setWorkspace(w)
        void api.invoke('window.setProject', w.projectId, false).catch(e => console.warn(`[창] 작업 폴더 알리기 실패: ${errText(e)}`))
        console.info(`[화면] 미니 작업 폴더 준비 ${Math.round(performance.now() - started)}ms`)
      }).catch(e => { if (alive) { setLead(null); onError(translate('workspace:miniFailed', { error: errText(e) })) } })
    }
    return () => { alive = false; selectionSeq.current++ }
  }, [advanced, win.ready])

  // 방 목록을 먼저 반영한 뒤 리드 확인을 시작한다. 목록과 입력창은 이 결과를 기다리지 않는다.
  useEffect(() => {
    if (advanced || !win.ready || !workspace || !miniSettings) return
    setLead(undefined)
    let alive = true
    let preparedFrame = 0
    const frame = requestAnimationFrame(() => {
      preparedFrame = requestAnimationFrame(() => {
        console.info(`[화면] 미니 화면 표시 ${Math.round(performance.now() - miniOpenedAt.current)}ms`)
        const started = performance.now()
        console.info('[미니] 리드 준비 시작')
        const request = (fixedLead === undefined
          ? Promise.all([api.invoke('ai.status'), api.invoke('basic.lastLead')]).then(([s, last]) => pickLead(s, last))
          : api.invoke('accounts.list').then(rows => {
            const row = rows.find(r => r.account.id === fixedLead && r.installed && r.login !== 'logged_out')
            return row ? { provider: row.account.provider, accountId: row.account.id, model: 'default' } : null
          })).then(next => {
          if (alive) setLead(next)
          console.info(`[미니] 리드 선택 완료 ${Math.round(performance.now() - started)}ms`)
          return next
        }).catch(e => {
          if (alive) { setLead(null); onError(errText(e)) }
          return null
        })
        miniLeadRequest.current = request
        void api.invoke('ai.startChecks').catch(onError)
      })
    })
    return () => { alive = false; miniLeadRequest.current = null; cancelAnimationFrame(frame); cancelAnimationFrame(preparedFrame) }
  }, [advanced, win.ready, workspace?.projectId, onError, !!miniSettings, fixedLead, fixedStatus])

  useEffect(() => {
    if (advanced || room !== 'list' || roomOnly || !workspace || !lead) return
    const key = JSON.stringify([workspace.projectId, lead.provider, lead.accountId])
    const started = performance.now()
    console.info('[미니] 새 대화 리드 미리 준비 시작')
    const result = api.invoke('draft.prestart', workspace.projectId, lead.provider, 'default', lead.accountId)
      .then(value => { console.info(`[미니] 리드 준비 요청 완료 ${Math.round(performance.now() - started)}ms`); return value })
      .catch(e => { console.warn(`[미니] 리드 준비 실패 ${Math.round(performance.now() - started)}ms`, errText(e)); return null })
    miniWarm.current = { key, result }
  }, [advanced, room, roomOnly, workspace?.projectId, lead?.provider, lead?.accountId])

  useEffect(() => () => {
    const warm = miniWarm.current
    miniWarm.current = null
    if (warm) void warm.result.then(value => { if (value) void api.invoke('draft.stop', value.draftId).catch(onError) })
  }, [advanced, workspace?.projectId])

  useEffect(() => {
    if (statuses.length && (advanced || fixedLead === undefined)) setLead(current => advanced || current !== undefined ? pickLead(statuses, current ?? null) : current)
  }, [statuses])

  useEffect(() => {
    if (!advanced || !win.ready || lead === undefined || recent === null) return
    const frame = requestAnimationFrame(() => { void api.invoke('ai.startChecks').catch(onError) })
    return () => cancelAnimationFrame(frame)
  }, [win.ready, lead !== undefined, advanced, recent === null, !!workspace])

  // 알림을 누르면 그 대화로 이동
  const [noticeConversation, setNoticeConversation] = useState<OpenConversationEvent>()
  useEffect(() => api.onOpenConversation(setNoticeConversation), [])
  useEffect(() => {
    if (!noticeConversation || !win.ready || (advanced && (recent === null || restoring))) return
    const { projectId, conversationId, conversation: known, project: knownProject } = noticeConversation
    setNoticeConversation(undefined)
    void (async () => {
      try {
        const found = advanced ? known ?? (await api.invoke('conversations.list', projectId, true)).find(c => c.id === conversationId)
          : await api.invoke('messenger.conversation', projectId, conversationId)
        if (!found) return
        if (advanced && (selected?.id ?? homeWorkspace?.projectId) !== projectId) {
          const project = recent?.find(p => p.id === projectId)
          if (project) {
            if (!(await select(project))) return
          } else {
            const home = await api.invoke('basic.workspace', 'home')
            if (home.projectId === projectId) {
              if (!(await select(null, true, home))) return
            } else if (!knownProject || !(await select(knownProject))) return
          }
        }
        if (advanced) await pick(found)
        else await openMiniConversation(found)
      } catch (e) { onError(translate('workspace:chatFailed', { error: errText(e) })) }
    })()
  }, [noticeConversation, win.ready, advanced, recent, restoring, selected?.id, homeWorkspace?.projectId, select, pick, onError])

  const openFolder = async (): Promise<void> => {
    const started = performance.now()
    console.info('[열기] 폴더 선택 시작')
    try {
      const p = await api.invoke('projects.add')
      if (p) await select(p)
      console.info('[열기] 폴더 선택 완료', Math.round(performance.now() - started), 'ms')
    } catch (e) {
      console.error('[열기] 폴더 선택 오류', e)
      onError(translate('workspace:folderFailed', { error: errText(e) }))
    }
  }

  const pickFile = async (): Promise<void> => {
    if (!draftProject) return
    const started = performance.now()
    console.info('[열기] 파일 선택 시작')
    try {
      const file = await api.invoke('fs.open', draftProject)
      if (file) await advancedTabs.open(draftProject, file.absolutePath, file.outside)
      console.info('[열기] 파일 선택 완료', Math.round(performance.now() - started), 'ms')
    } catch (e) {
      console.error('[열기] 파일 선택 오류', e)
      onError(errText(e))
    }
  }

  const removeFromRecent = async (p: Project): Promise<void> => {
    try {
      await api.invoke('projects.remove', p.id)
      setRecent(rs => removeRecent(rs ?? [], p.id))
    } catch (e) {
      onError(translate('workspace:removeRecentFailed', { error: errText(e) }))
    }
  }

  const relocate = async (p: Project) => {
    try {
      const next = await api.invoke('projects.relocate', p.id)
      if (next) { setRecent(rs => openRecent(rs ?? [], next)); await select(next) }
    } catch (e) { onError(errText(e)) }
  }

  /** 파일 카드 "열기"·답 안 링크: 폴더는 탐색기, 파일은 모드에 맞는 편집기 */
  const openFile = async (file: string) => {
    if (!conversation) return
    const { projectId } = conversation
    const started = performance.now()
    let kind = '경로'
    try {
      const resolved = await api.invoke('fs.resolve', projectId, file)
      kind = resolved.isDirectory ? '파일 탐색기' : '편집기'
      console.info(`[대화 링크] ${kind} 열기 시작`, file)
      if (resolved.isDirectory) {
        await api.invoke('fs.openExternal', projectId, resolved.absolutePath, resolved.outside)
        console.info(`[대화 링크] ${kind} 열기 완료 ${Math.round(performance.now() - started)}ms`)
        return
      }
      if (!advanced) setMiniOpen(true)
      const tabId = await t.open(projectId, file, true)
      if (advanced && tabId === FILE_PREVIEW_ID) revealEditor.current()
      if (tabId) console.info(`[대화 링크] ${kind} 열기 완료 ${Math.round(performance.now() - started)}ms`)
    } catch (e) {
      const message = errText(e)
      console.error(`[대화 링크] ${kind} 열기 실패 ${Math.round(performance.now() - started)}ms`, file, message)
      onError(message)
    }
  }
  // '한울로 열기'(연결 프로그램·우클릭)로 받은 파일·폴더: 폴더는 그 프로젝트로, 파일은 편집기 탭(작업 폴더 밖이어도)으로 차례로 연다
  const [openRequests, setOpenRequests] = useState<OpenPathRequest[]>([])
  const openHandling = useRef(false)
  useEffect(() => {
    if (!advanced || !win.ready) return
    const take = () => void api.invoke('window.takeOpenPaths')
      .then(list => { if (list.length) { console.info(`[열기] 한울로 열기 요청 ${list.length}건 받음`); setOpenRequests(q => [...q, ...list]) } })
      .catch(e => console.error(`[열기] 한울로 열기 요청 읽기 오류: ${errText(e)}`))
    take()
    return api.onOpenPaths(take)
  }, [advanced, win.ready])
  const nextOpen = openRequests[0]
  useEffect(() => {
    if (!nextOpen || openHandling.current || recent === null) return
    if (nextOpen.kind === 'file' && !draftProject) {
      // 프로젝트(또는 홈 폴더)가 정해진 뒤 연다. 고른 프로젝트 폴더가 없어졌으면 홈 폴더로 바꿔 연다
      if (selected?.missing) { console.info('[열기] 프로젝트 폴더가 없어 홈 폴더에서 파일을 엽니다'); void select(null, false) }
      return
    }
    openHandling.current = true
    const started = performance.now()
    const what = nextOpen.kind === 'folder' ? `폴더 ${nextOpen.project.path}` : `파일 ${nextOpen.path}`
    console.info(`[열기] 한울로 열기 시작: ${what}`)
    void (async () => {
      try {
        if (nextOpen.kind === 'folder') {
          setRecent(rs => openRecent(rs ?? [], nextOpen.project))
          await select(nextOpen.project)
        } else {
          const resolved = await api.invoke('fs.resolve', draftProject!, nextOpen.path)
          await advancedTabs.open(draftProject!, resolved.absolutePath, resolved.outside)
        }
        console.info(`[열기] 한울로 열기 완료 ${Math.round(performance.now() - started)}ms: ${what}`)
      } catch (e) {
        console.error(`[열기] 한울로 열기 오류 ${Math.round(performance.now() - started)}ms: ${what}`, e)
        onError(translate('workspace:openFailed', { error: errText(e) }))
      } finally {
        openHandling.current = false
        setOpenRequests(q => q.slice(1))
      }
    })()
  }, [nextOpen, recent === null, draftProject, selected?.missing])

  const linkProject = conversation?.projectId
  const linkScope = useMemo(() => linkProject ? { projectId: linkProject, advanced } : null, [linkProject, advanced])
  const openResultDiff = (id: string, file: string) => {
    if (!conversation || viewKey(conversation.id) !== viewKey(id) || conversation.projectId !== draftProject || !advancedTabs.ready) return
    advancedTabs.workspace.open(workingDiffTab([file]))
    follow.revealEditor()
  }

  // 보낼 때 한 번만 만든다(보내기가 실패해 다시 보내도 대화가 둘 생기지 않게)
  const listProject = selected?.id ?? homeWorkspace?.projectId
  const [listVersion, setListVersion] = useState(0) // 새 대화가 생기면 일반 모드 대화 목록을 다시 읽는다
  const completeConversation = (item: Conversation) => {
    void api.invoke('conversations.setArchived', item.id, !item.archived)
      .then(() => setListVersion(v => v + 1)).catch(e => onError(errText(e)))
  }
  const createDraft = useMemo(() => draftProject && currentLead ? lazyOnce(async (draftId?: string) => {
    const warm = miniWarm.current
    const key = JSON.stringify([draftProject, currentLead.provider, currentLead.accountId])
    const prepared = !advanced && !draftId && warm?.key === key ? await warm.result : null
    return api.invoke('conversations.create', draftProject, translate('main:newChat'), currentLead.provider, 'default', draftId ?? prepared?.draftId, currentLead.accountId)
  }) : null,
    [draftProject, currentLead?.provider, currentLead?.accountId, conversation?.id, advanced && selectedChatTab.id])
  const wantsDraft = advanced ? !conversation : miniSendTarget(mini.state, conversation?.id ?? null) === 'new'
  const draft: ChatDraft | null = wantsDraft && !restoring && currentLead && createDraft && draftProject && (!advanced || chatTabs?.projectId === draftProject) ? {
    projectId: draftProject, provider: currentLead.provider, accountId: currentLead.accountId, model: 'default',
    onModel: model => setLead(l => l && { ...l, model }),
    onLead: (provider, account) => {
      const next = { provider, model: 'default', accountId: account?.accountId }
      console.info(`[대화] 새 대화 리드 선택 ${account?.accountId ?? provider}`)
      if (advanced) setDraftLeads(previous => new Map(previous).set(selectedChatTab.id, next))
      else setLead(next)
    },
    ...(advanced && {
      sending: sendingDrafts.has(selectedChatTab.id),
      onSending: (value: boolean) => setSendingDrafts(previous => {
        const next = new Set(previous)
        if (value) next.add(selectedChatTab.id); else next.delete(selectedChatTab.id)
        return next
      })
    }),
    create: createDraft,
    onCreated: c => {
      const keepDraftPanel = () => {
        draftPanelKeys.current.set(viewKey(c.id), draftPanelKey)
        if (!advanced) setDraftPanelNumber(number => number + 1)
        console.info(`[대화] ${advanced ? '본창' : '미니'} 초안에서 대화로 전환 ${c.id} (화면 유지)`)
      }
      const moved = !!composerKey && moveDraft(composerKey, c)
      if (moved) keepDraftPanel()
      if (advanced) {
        void changeChatTabs({ type: 'open', conversation: c, origin: { tabId: selectedChatTab.id, conversationId: null, ...(moved && { created: true }) } }, draftProject)
        setDraftLeads(previous => {
          const next = new Map(previous); next.delete(selectedChatTab.id); return next
        })
        setListVersion(v => v + 1)
      }
      else {
        setStartDraft(null); setConversation(c); mini.open(); void pick(c)
        if (draftProject) void roomForCreated(messengerRoom, draftProject, c.id).then(setMessengerRoom).catch(e => onError(errText(e)))
      }
    }
  } : null
  const basicEmpty = advanced && chatTabsRestoreError && draftProject ? <div className="chat-empty">
    <p role="alert">{chatTabsRestoreError}</p>
    <button onClick={() => { void select(selected, false, homeWorkspace ?? undefined) }}>{translate('workspace:readAgain')}</button>
  </div> : !advanced && lead === undefined && miniPending ? <div className="chat-empty" role="status"><p>{miniPending.text}</p><p>{translate('workspace:preparingLead')}</p></div>
    : lead === undefined || restoring || (advanced && !selected && !homeWorkspace && recent === null) ? <div className="skeleton-lines chat-skeleton"><span /><span /></div>
    : lead === null ? <div className="chat-empty">{!advanced && miniPending && <p>{miniPending.text}</p>}<p>{translate('workspace:noAccounts')}</p><p className="muted">{translate('workspace:signInHint')}</p><button onClick={openSettings}>{translate('workspace:openSettings')}</button></div>
    : advanced && selected?.missing ? <div className="chat-empty"><p>{translate('workspace:openFolderHint')}</p></div>
    : <div className="chat-empty"><p>{translate('workspace:askHelp')}</p><p className="muted" title={advanced ? selected?.path ?? homeWorkspace?.path : workspace?.path}>{advanced ? selected ? translate('workspace:aiInFolder', { name: selected.name }) : translate('workspace:aiInHome') : translate('workspace:aiInWorkFolder')}</p></div>

  const followDiff = useFollowDiff(explorerProject?.id ?? '')
  const bodyRef = useRef<HTMLDivElement>(null)
  const appRef = useRef<HTMLDivElement>(null)
  const replyOpen = room === 'chat' || miniSending
  const panes = usePanes(advanced, bodyRef)
  const selectSideView = useCallback((view: SidebarView) => {
    if (view === 'git') refreshGit.current()
    setSideView(view)
    saveSidebarView(view)
    console.info(`[왼쪽 칸] ${view} 탭`)
  }, [])
  useEffect(() => {
    const show = () => {
      selectSideView('git')
      if (!sidebar.open) sidebar.toggle()
    }
    turnListRequests.addEventListener('show', show)
    return () => turnListRequests.removeEventListener('show', show)
  }, [selectSideView, sidebar.open, sidebar.toggle])
  const showSide = (view: SidebarView, focus?: string) => {
    selectSideView(view)
    if (!sidebar.open) sidebar.toggle()
    if (focus) requestAnimationFrame(() => document.querySelector<HTMLElement>(focus)?.focus())
  }
  useShortcut('explorer', () => showSide('explorer', '.advanced-explorer-row[aria-current="true"], .advanced-explorer-heading'), advanced)
  useShortcut('search', () => showSide('search', '.advanced-side-search input'), advanced)
  useShortcut('git', () => showSide('git'), advanced)
  useShortcut('findFile', () => setQuickOpen(true), !!explorerProject)
  const startConversation = () => {
    if (miniSending) return
    if (!advanced) mini.reset()
    void pick(null).then(() => requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('.chat:not([hidden]) form.composer textarea')?.focus()))
  }
  useShortcut('newConversation', startConversation)
  useEditorChords()
  const savable = advanced && advancedTabs.ready ? visibleEditorTab(advancedTabs.workspace.state) : undefined
  useEffect(() => {
    if (!win.ready || !requestedScheduleNotice) return
    setRequestedScheduleNotice(undefined)
    if (advanced) {
      selectSideView('schedule')
      if (!sidebar.open) sidebar.toggle()
    } else { setRoom('list'); setMessengerTab('schedule') }
  }, [requestedScheduleNotice, win.ready, advanced, sidebar.open, sidebar.toggle, selectSideView])
  const chatTarget = advanced ? JSON.stringify([draftProject, selectedChatTab.id, conversation?.id, conversation?.provider ?? currentLead?.provider, conversation?.leadAccountId]) : undefined
  function putInComposer(message: string, make = false) {
    const body = bodyRef.current
    const chatContainer = advanced ? '.chat-column-body' : '.messenger-room-view'
    const input = body?.querySelector<HTMLTextAreaElement>(`${chatContainer} .chat:not([hidden]) form.composer textarea[role="combobox"]`)
    if (!input || input.disabled || !input.getClientRects().length || body?.dataset.chatTarget !== chatTarget) {
      throw new Error(translate('workspace:chatRequired'))
    }
    if (make) { input.dispatchEvent(new CustomEvent('addon-create', { detail: message })); input.focus(); return }
    if (input.value && input.value !== message) throw new Error(translate('workspace:draftInProgress'))
    if (input.value !== message) {
      // React의 onChange로 입력 상태도 갱신한다.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, message)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    input.focus()
    console.info('[일정·애드온] 대화 입력칸에 넣기 완료')
  }
  const sendText = useRef<((text: string) => Promise<boolean>) | null>(null)
  // 애드온 화면의 insertText·sendToAI: 보고 있는 대화로, 미니에서 대화를 보고 있지 않으면 새 대화로
  useEffect(() => {
    const refresh = () => {
      const style = getComputedStyle(document.body)
      const theme = Object.fromEntries(['bg','fg','accent','bg-soft','border','muted'].map(k => [k, style.getPropertyValue('--'+k).trim()]))
      void api.invoke('addons.theme', { ...theme, font: style.fontFamily, scheme: style.colorScheme }).catch(console.error)
    }
    const observer = new MutationObserver(refresh)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style','data-theme'] })
    observer.observe(document.head, { childList: true, subtree: true, characterData: true })
    refresh()
    return () => observer.disconnect()
  }, [])
  const addonInput = useRef<(input: AddonInput) => void>(() => undefined)
  addonInput.current = ({ text, send }) => {
    if (!advanced && room !== 'chat') { startWith(text, send); return }
    try {
      if (!send) putInComposer(text)
      else if (sendText.current) sendText.current(text)
      else throw new Error(translate('workspace:chatRequired'))
    } catch (e) { onError(errText(e)) }
  }
  useEffect(() => api.onAddonInput(input => addonInput.current(input)), [])
  // 메신저 애드온·일정에서 넣을 말은 새 대화 방을 연 뒤 입력칸에 넣는다
  function startWith(message: string, send = false, make = false) {
    newMiniConversation()
    setStartDraft(++startDraftSeq.current)
    setMiniPending({ text: message, send, make })
  }
  useEffect(() => {
    if (advanced || !miniPending || room !== 'chat' || !draft) return
    let submitFrame = 0
    const frame = requestAnimationFrame(() => {
      try {
        putInComposer(miniPending.text, miniPending.make)
        if (miniPending.send) submitFrame = requestAnimationFrame(() => {
          const button = bodyRef.current?.querySelector<HTMLButtonElement>('.messenger-room-view .chat:not([hidden]) form.composer button[type="submit"]')
          if (!button || button.disabled) onError(translate('workspace:cannotSend'))
          else { button.click(); console.info('[메신저] 새 대화 보내기 요청') }
          setMiniPending(null)
        })
        else setMiniPending(null)
      } catch (e) { onError(errText(e)); setMiniPending(null) }
    })
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(submitFrame) }
  }, [advanced, miniPending, room, !!draft])
  const startSchedule = async (id: string, date: string, alert?: MessengerAlert) => {
    const selectedLead = currentLead === undefined ? await miniLeadRequest.current : currentLead
    const target = alert
      ? await api.invoke('messenger.startSchedule', alert.roomId, alert.id, selectedLead?.provider, selectedLead?.accountId)
      : await api.invoke('schedule.start', id, date, selectedLead?.provider, selectedLead?.accountId)
    setMessengerTab('chat')
    if (!target.conversation) throw new Error(translate('workspace:scheduleChatMissing'))
    if (await openMiniConversation(target.conversation, target.room) && target.prompt)
      setScheduleStart({ roomId: target.room.id, conversationId: target.conversation.id, text: target.prompt })
  }
  const startRef = useRef(startSchedule)
  startRef.current = startSchedule
  useEffect(() => {
    if (!advanced && workspace?.projectId && win.ready) return api.onStartSchedule((id, date) => {
      void startRef.current(id, date).catch(error => onError(errText(error)))
    })
  }, [advanced, workspace?.projectId, win.ready, onError])
  const openRoomRef = useRef<(roomId: string) => void>(() => undefined)
  const roomProps = useRoom({ room: advanced ? null : messengerRoom, setRoom: setMessengerRoom, conversationTitle: conversation?.title, onError,
    settings: miniSettings, lead: conversation?.provider ? { provider: conversation.provider, accountId: conversation.leadAccountId ?? undefined } : currentLead,
    onProceed: text => {
      if (!sendText.current) throw new Error(translate('workspace:cannotSend'))
      return sendText.current(text)
    },
    onOpenRoom: roomId => openRoomRef.current(roomId),
    preserveRoomOnComplete: !!roomOnly, onLeave: () => setRoom('list'), onContinue: carry => startWith(carry) })
  // 한울 알림 카드에서 일정 방 열기
  openRoomRef.current = roomId => {
    if (!workspace?.projectId) return
    const started = performance.now()
    console.info(`[메신저] 알림 카드에서 방 열기 시작 room=${roomId}`)
    void api.invoke('messenger.room', roomId).then(({ room: target, conversation: c }) => {
      if (target.kind === 'chat' && target.conversationId && !c) throw new Error(translate('workspace:officialChatMissing'))
      setMessengerTab('chat')
      openMessengerRoom(target, c)
      console.info(`[메신저] 알림 카드에서 방 열기 완료 ${Math.round(performance.now() - started)}ms`)
    }).catch(e => { console.warn(`[메신저] 알림 카드에서 방 열기 오류 ${Math.round(performance.now() - started)}ms`, errText(e)); onError(errText(e)) })
  }
  useEffect(() => api.onOpenMessengerRoom(roomId => openRoomRef.current(roomId)), [])
  // 이 창이 보이는 메신저 방을 본체에 알린다(보이는 방은 안 읽음을 지우고 세지 않음)
  const viewingRoom = !advanced && room === 'chat' ? messengerRoom?.id ?? null : null
  useEffect(() => { api.invoke('messenger.viewing', viewingRoom).catch(e => console.error('[메신저] 보는 방 알리기 실패', errText(e))) }, [viewingRoom])
  // 방 창: 작업 폴더를 읽으면 그 방을 연다
  const roomOpened = useRef(false)
  useEffect(() => {
    if (!roomOnly || roomOpened.current || !workspace?.projectId) return
    roomOpened.current = true
    openRoomRef.current(roomOnly)
  }, [roomOnly, workspace?.projectId])
  // 설정 창에서 미니 작업 폴더를 바꾸면 미니 창도 따라간다
  useEffect(() => api.onSettingsChanged(change => {
    if (change !== 'workspace' || advanced || roomOnly) return
    void api.invoke('basic.workspace').then(w => {
      console.info('[설정] 다른 창에서 작업 폴더 바뀜')
      setWorkspace(w); setConversation(null); mini.reset(); setRoom('list'); setMessengerRoom(null)
      void api.invoke('window.setProject', w.projectId, false).catch(e => console.warn(`[창] 작업 폴더 알리기 실패: ${errText(e)}`))
    }).catch(e => onError(errText(e)))
  }), [advanced])

  return (
    <div ref={appRef} className={`app ${advanced ? 'advanced' : 'basic'}`}>
      {roomOnly && <FrameHeader title={messengerRoom?.title ?? conversation?.title ?? translate('workspace:messengerRoom')} />}
      {!roomOnly && <Header mode={win.mode} pinned={win.pinned} showOther={advanced || room === 'list'} onOther={() => showWindow(advanced ? 'mini' : 'main', '머리줄')}
        aiPanel={advanced ? { open: chatOpen, waiting: !!selectedPermission, onToggle: toggleChat } : undefined}
        onPin={value => void win.setPinned(value).catch(e => setError(errText(e)))} onSettings={advanced ? openSettings : () => {
          console.info('[설정] 미니 창 설정 열기')
          const target = room === 'chat' && conversation ? { conversationId: conversation.id }
            : currentLead ? { provider: currentLead.provider, accountId: currentLead.accountId } : {}
          void api.invoke('window.openSettings', target).catch(e => onError(errText(e)))
        }}
        title={advanced && <ProjectTitle project={selected} />}
        menu={advanced && <MenuBar current={selected} recent={recent} onOpen={p => { console.info('[열기] 최근 프로젝트', p.name); void select(p) }} onRemove={p => void removeFromRecent(p)} actions={{
          newConversation: startConversation, newWindow: () => openWindow('메뉴'),
          openFile: draftProject ? () => void pickFile() : undefined, openFolder: () => void openFolder(),
          clone: () => { console.info('[열기] Git 저장소 가져오기'); setCloning(true) },
          save: savable ? () => void advancedTabs.save(fileModelId(savable)) : undefined,
          closeFolder: selected ? () => { console.info('[열기] 폴더 닫기'); void select(null) } : undefined,
          shortcuts: () => { console.info('[설정] 단축키 열기'); setSettings('shortcuts') }, settings: openSettings,
          ...(explorerProject && { build: () => void tasks.open('build'), rebuild: () => void tasks.open('rebuild'), test: () => void tasks.open('test'),
            runTask: () => void tasks.open('run'), configureBuild: () => void tasks.open('configure') })
        }} />} />}
      <div className="app-body" ref={bodyRef} data-chat-target={chatTarget}
        style={advanced ? { gridTemplateColumns: `${sidebar.open ? panes.widths.sidebar : 0}px minmax(0, 1fr) ${chatOpen ? panes.widths.chat : 0}px` } : undefined}>
        <FollowGit.Provider value={followGit}>
        {advanced && <SidePanel
          onOpenDiff={advancedTabs.ready ? tab => advancedTabs.workspace.open(tab) : undefined}
          view={sideView} open={sidebar.open} onToggle={sidebar.toggle} onView={selectSideView}
          scheduleTools={{
            onAddonInput: putInComposer,
            onOpenAddon: advancedTabs.ready ? addon => advancedTabs.workspace.open({ kind: 'addon', key: addon.id, title: addon.name }) : undefined,
            provider: conversation?.provider ?? lead?.provider, projectId: conversation?.projectId ?? draftProject, accountId: conversation?.leadAccountId ?? undefined
          }}
          workerRunning={!!conversation && runningWorkerConversation === conversation.id}
          onClone={() => setCloning(true)}
          gitError={git?.project === explorerProject ? git?.error : undefined}
          gitBranch={git?.project === explorerProject ? git?.branch : undefined}
          notice={multi && multi === selected?.id && <div className="multi-notice" role="status">
            <span>{translate('workspace:multiProject')}</span>
            <button className="icon" aria-label={translate('workspace:dismissHint')} title={translate('common:close')} onClick={() => { dismissed.current.add(multi); setMulti(null) }}>✕</button>
          </div>}
          explorerFallback={selected?.missing ? <div className="tree-info" role="alert">{translate('workspace:folderMissing', { path: selected.path })}
              <button onClick={() => void removeFromRecent(selected)}>{translate('workspace:removeFromList')}</button>
              <button onClick={() => void relocate(selected)}>{translate('workspace:relocateFolder')}</button>
            </div> : !selected && <div className="tree-info project-start">
              <button onClick={() => void openFolder()}>{translate('main:openFolder')}</button>
              <button title={translate('workspace:newProjectHint')} onClick={() => void openFolder()}>{translate('workspace:newProject')}</button>
              <button onClick={() => setCloning(true)}>{translate('workspace:cloneRepository')}</button>
              {!!recent?.length && <div className="section-head"><span>{translate('main:recentProjects')}</span></div>}
              {recent?.map(p => <button key={p.id} className="ghost" title={p.path} onClick={() => select(p)}>{p.name}</button>)}
            </div>}
          conversations={listProject ? <ConversationList
              key={`c-${listProject}-${listVersion}`}
              projectId={listProject}
              selectedId={conversation?.id ?? null}
              selectedAccountId={conversation?.leadAccountId}
              waitingPermissions={waitingPermissions}
              onSelect={pick}
              onOpenTab={c => { setChatOpen(true); void changeChatTabs({ type: 'open', conversation: c, newTab: true }, c.projectId) }}
              onComplete={completeConversation}
              onError={onError}
            /> : undefined}
          explorer={explorerProject ? {
            projectId: explorerProject.id, name: explorerProject.name, path: explorerProject.path,
            activePath: activeWorkspacePath(advancedTabs.workspace.state, {
              projectId: explorerProject.id, workspaceProjectId: advancedTabs.workspaceProjectId,
              getFile: advancedTabs.getTab, followDiff,
            }),
            gitMarks: git?.project === explorerProject ? git.marks : undefined,
            onOpenFile: (rel, preview) => void advancedTabs.open(explorerProject.id, rel, false, preview),
            onRename: (rel, name) => advancedTabs.rename(explorerProject.id, rel, name),
            onMove: (rel, dir) => moveExplorerEntry(explorerProject.id, rel, dir),
            onTrash: rels => advancedTabs.trash(explorerProject.id, rels),
            onRefreshGit: () => refreshGit.current(), onError
          } : undefined}>
          <UiSlot name="side-panel" />
          <UiSlot name="status-bar" />
          <UiSlot name="command-list" />
        </SidePanel>}

        {advanced && <CenterArea revealSidebar={!sidebar.open && <SidebarToggle open={false} onToggle={sidebar.toggle} />}
          editor={<Workspace t={advancedTabs} projectId={draftProject} gitMarks={git?.project === explorerProject ? git.marks : undefined}
            terminalOpen={terminalOpen && !!explorerProject} onToggleTerminal={explorerProject ? () => toggleTerminal('버튼') : undefined} follow={follow} />}
          projectId={explorerProject?.id ?? null} open={terminalOpen} onOpen={setTerminalOpen} onError={onError} revealEditor={follow.reveal}
          launched={tasks.launched} onTaskAttached={tasks.attached} />}
        </FollowGit.Provider>
        {(() => {
          const chat = (headerActions?: React.ReactNode) => <ConversationLinkScope.Provider value={linkScope}><ChatPanel sendText={sendText} key={conversation ? chatPanelKey(conversation.id) : draftPanelKey} conversation={conversation} conversationViewKey={conversation && viewKey(conversation.id)} onFile={openFile} draft={draft} composerBuffer={composerBuffer} headerActions={headerActions} empty={!advanced && messengerRoom?.kind === 'schedule' && lead ? <div className="chat-empty"><p className="muted">{translate('workspace:scheduleReplyHint')}</p></div> : basicEmpty}
            onNew={advanced ? openRewound : newMiniConversation} onOpen={advanced ? pick : c => { void openMiniConversation(c).catch(e => onError(errText(e))) }} getIdeContext={fileModels.getCodexIdeContext}
            mini={advanced ? undefined : {
              replyOpen, onDraftSending: setMiniSending,
              toolPanel: miniToolPanel, onToolPanel: setMiniToolPanel, projectId: conversation?.projectId ?? draftProject,
              onFold: null, folded: false, noTools: true,
              room: { onBack: roomOnly ? () => { console.info('[메신저] 방 창 닫기'); void api.invoke('window.control', 'close') } : () => { console.info('[메신저] 목록으로'); setMiniPending(null); setRoom('list') }, backDisabled: miniSending || (!!miniPending && lead !== null),
                scheduleStart: scheduleStart && scheduleStart.roomId === messengerRoom?.id && scheduleStart.conversationId === conversation?.id
                  ? { text: scheduleStart.text, consume: () => setScheduleStart(undefined) } : undefined,
                onNewWindow: !roomOnly && messengerRoom ? () => { const id = messengerRoom.id
                  // 방은 새 창으로 옮기고 미니 창은 목록으로 돌아간다
                  mini.reset(); setMessengerRoom(null); setConversation(null); setRoom('list')
                  void openRoomWindow(id).catch(e => onError(errText(e))) } : undefined, ...roomProps,
                remaining: !messengerRoom && !conversation && !miniSending && !miniPending && lead && <RemainingWork />,
                workHint: !roomProps.replaceComposer && <WorkHint projectId={workspace?.projectId ?? null} roomId={messengerRoom?.id} onError={onError} onOpen={id => openRoomRef.current(id)} /> },
              noAccount: lead === null
            }}
            onRunningWorkerConversation={advanced ? setRunningWorkerConversation : undefined} /></ConversationLinkScope.Provider>
          return <OpenCodePreview.Provider value={advanced ? advancedTabs.ready && openCodePreview : null}>{advanced ? <SavedAddonPage.Provider value={conversation && conversation.projectId === draftProject
            ? advancedTabs.showSavedAddon : undefined}><ResultDiff.Provider value={advancedTabs.ready ? openResultDiff : undefined}>
            <ChatColumn key={selected?.id ?? 'none'} open={chatOpen} conversation={conversation} projectId={draftProject} provider={conversation?.provider ?? currentLead?.provider ?? null} onError={onError}
              tabs={chatTabs?.tabs ?? [emptyChatTab]} selectedTabId={selectedChatTab.id} selectedViewKey={conversation ? chatPanelKey(conversation.id) : draftPanelKey}
              waitingPermissions={waitingPermissions} sendingDrafts={sendingDrafts} permission={selectedPermission}
              onSelectTab={tabId => { void changeChatTabs({ type: 'select', tabId }) }}
              onNewTab={() => { void changeChatTabs({ type: 'open', conversation: null, newTab: true }) }}
              onCloseTab={tabId => draftProject ? changeChatTabs({ type: 'close', tabId }, draftProject) : Promise.resolve(false)}
              onComplete={completeConversation}
              onCliResume={(c, tabId, previousConversationId) => {
                const created = !previousConversationId && moveDraft(tabId, c)
                void changeChatTabs({ type: 'open', conversation: c, origin: { tabId, conversationId: previousConversationId ?? null, ...(created && { created }) } }, c.projectId)
              }}>{chat}</ChatColumn>
          </ResultDiff.Provider></SavedAddonPage.Provider>
            : <StartWork.Provider value={startSchedule}>{room === 'list' && roomOnly ? <div className="skeleton-lines chat-skeleton"><span /><span /></div>
              : room === 'list'
              ? <MessengerList tab={messengerTab} onTab={setMessengerTab} projectId={workspace?.projectId ?? null} currentRoom={messengerRoom?.id ?? null}
                  onOpen={openMessengerRoom} onNew={newMiniConversation} onSend={text => startWith(text, true)}
                  onDeleted={id => {
                    if (workspace) composerBuffers.current.delete(conversationKey(workspace.projectId, id))
                    mini.forget(id)
                    if (messengerRoom?.conversationId === id) setMessengerRoom(null)
                    if (id === conversation?.id) void pick(null)
                  }} onError={onError}
                  tools={{ onAddonInput: (text, make) => startWith(text, false, make), provider: conversation?.provider ?? lead?.provider, accountId: conversation?.leadAccountId ?? undefined }} />
              : <div className="messenger-room-view">{miniSending && !conversation && <div role="status" className="muted">{translate('workspace:preparingSend')}</div>}{chat()}</div>}</StartWork.Provider>}</OpenCodePreview.Provider>
        })()}
        {advanced && sidebar.open && <PaneHandle which="sidebar" {...panes} />}
        {advanced && chatOpen && <PaneHandle which="chat" {...panes} />}
        {!advanced && miniOpen && <MiniEditor t={fileModels} onError={onError} onClose={() => setMiniOpen(false)} />}
      </div>

      {tasks.selection && <ProjectTaskPicker selection={tasks.selection} onClose={tasks.close} onChoose={task => void tasks.choose(task)} />}
      {(error || notice) && (
        <div className="toast" role="alert">
          <span>{error ?? notice}</span>
          <button className="small" onClick={() => { setError(null); setNotice(null) }}>{translate('common:close')}</button>
        </div>
      )}
      {closeDialog.pendingClose && <CloseDialog tab={closeDialog.pendingClose} onChoose={(c) => void closeDialog.resolveClose(c)} />}
      <PermissionDialog key={advanced ? 'legacy-advanced' : 'legacy-basic'} inline={!advanced && !replyOpen} />
      <ConfirmDialog />
      {screenRendered && <UpdateWindow />}
      {quickOpen && explorerProject && <QuickOpen projectId={explorerProject.id} onClose={() => setQuickOpen(false)}
        onOpen={rel => void advancedTabs.open(explorerProject.id, rel)} />}
      {cloning && <CloneDialog onClose={() => setCloning(false)} onCloned={p => {
        setCloning(false)
        if (advanced) select(p)
        else setNotice(translate('workspace:cloned', { path: p.path }))
      }} />}
      {firstRun && <FirstRun rules={firstRun} onClose={closeSettings} />}
      {settings && <AccountsSettings initialSection={settings ?? undefined} advanced={advanced} mcpProjectId={draftProject ?? undefined} mcpProvider={conversation?.provider ?? lead?.provider}
        teamTarget={conversation ? { conversationId: conversation.id } : currentLead ? { accountId: currentLead.accountId ?? null, provider: currentLead.provider } : undefined} project={advanced ? selected : null}
        onWorkspace={w => {
          setWorkspace(w)
          if (!advanced) {
            setConversation(null)
            mini.reset()
            void api.invoke('window.setProject', w.projectId, false).catch(e => console.warn(`[창] 작업 폴더 알리기 실패: ${errText(e)}`))
          }
        }}
        onClose={closeSettings} />}
    </div>
  )
}
