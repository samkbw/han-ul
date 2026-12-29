import { t } from '../../../shared/i18n'
import { formatDate } from '../../../shared/i18n/format'
import { escapeTaken, useShortcut } from '../shortcuts'
import { MessengerRoomHead } from '../messenger/Messenger'
import { splitScheduleReply } from '@shared/messenger'
import './chatPanel.css'
import { invertFollowUpKey } from '@shared/codexFollowups'
import { remoteControlOffered } from '@shared/remoteControl'
import { ClaudeMods } from './ClaudeMods'
import { PluginsPanel } from './PluginsPanel'
import { ContextIndicator } from './ContextIndicator'
import { McpPanel } from './McpPanel'
import { EXPLORER_ATTACH_EVENT, type ExplorerFile } from './Explorer'
import { Fragment, useCallback, useContext, useEffect, useImperativeHandle, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { commandRecord } from '../commandRecord'
import type { Attachment, ChatPermissionState, ChatSnapshot, CodexIdeContext, Conversation, DraftSettings, Message, Provider, SlashCommand, WorkerViewTask } from '@shared/ipc-types'
import { applyEchoMessages, applyTranscriptEvent, noticeLine, restoreInputText, restoreInputAttachments, claudeSendNowLabel } from '@shared/ipc-types'
import { CommandPalette, type PaletteItem } from './CommandPalette'
import { claudeCommandHighlight, composerCommandKey } from './Composer'
import { ComposerBar } from './ComposerBar'
import { setQuestionSlot } from './PermissionDialog'
import { SessionPicker, useListedTitle } from './SessionPicker'
import { withOutputStyles, outputStyleCommands, agentCommands, filterCommands, moveIndex, paletteQuery, pickCommand, withHanulActions, hanulAction, opensMcpSettings, opensPluginsSettings } from '../commandPalette'
import { claudeMentionAt, formatClaudeFileMention, replaceClaudeMention, type ClaudeFileMention } from '../claudeMentions'
import { api, errText } from '../api'
import { MarkdownReply } from './MarkdownReply'
import { CopyButton } from './CopyButton'
import { RemoteIcon } from './RemoteIcon'
import './remoteControl.css'
import { ResultFiles } from './ResultFiles'
import { SentFiles } from './SentFiles'
import { SentAttachmentImage } from './SentAttachmentImage'
import { presentationFiles } from '@shared/sentFiles'
import { ClaudeThinking, DispatchCard, SubagentCard } from './ChatActivity'
import { CodexElapsed, CodexGroup, CodexImages, CodexItem, CodexPlain, CodexTurnHeader, useCodexExpansion, type CodexExpansion } from './CodexActivity'
import { subagentTasks, type SubagentTask } from './SubagentTranscript'
import { groupClaudeActivities } from '../claudeActivities'
import { ClaudeActivity } from './ClaudeActivity'
import './claudeActivity.css'
import { codexEntries, codexRows, codexTurns, type CodexTurn } from '../codexActivities'
import { ActiveChatProgress } from './ActiveChatProgress'
import { CodexFollowups } from './CodexFollowups'
import { PendingSend } from './PendingSend'
import { MiniSchedule, type MiniToolPanel } from '../schedule/MiniSchedule'
import { AddonConfirmations } from '../addons/AddonConfirmations'
import { SidebarIcon } from './SidebarIcon'
import { composeAddon, splitAddon } from '@shared/addonMessage'
import { addonAnswerIds } from '../addons/answerActions'
import { recallPrompt } from '../promptHistory'
import { ChatPermissionPicker } from './ChatPermissionPicker'
import { useLeadTransitions } from '../leadTransitions'
import { LeadTransitionLabel, LeadTransitionStatus } from './LeadTransitionStatus'
import { useDelayedKey } from '../delayedKey'
import { consumeWorkerEvent, delegatedTo, dispatchView, progressReducer, type ProgressCard } from '../progress'
import { AdvancedChat, useWorkerTabs, WorkerTabs, workerStatus } from './WorkerTabs'
import { SubagentWorkTranscript, WorkerTranscript, type WorkerHistoryBodyProps } from './WorkerTranscript'
import { TeamStrip } from './TeamStrip'
import { ThinkingStatus } from './ThinkingStatus'
import { providerLabel } from '../team'
import { useProviderStatuses } from '../useProviderStatus'
import { RewindMenu } from './RewindMenu'
import { canRewind, takePrefill } from '../rewind'
import { usagePrompt, type LeadUsageChoice, type LeadUsageNotice } from '@shared/leadUsage'
import type { TeamModeInfo } from '@shared/ipc-types'
import { TeamLimitPrompt } from './TeamLimitPrompt'
import { useComposerField, type ChatComposerBuffer } from '../chatComposerBuffer'
import { LeadUsageBanner, LeadUsagePrompt } from './LeadUsagePrompt'
import { useBackdropDismiss } from '../useBackdropDismiss'
import { useMenuDismiss } from '../useMenuDismiss'

/**
 * 새 대화(기본·고급 공통): 처음 보낼 때 대화를 만든다(빈 대화가 쌓이지 않게). create는 한 번만 만드는 함수(lazyOnce)여야 한다.
 * draftId: 이 화면에서 미리 띄운 대화 AI 번호(같은 조건이면 그 프로세스를 그대로 쓴다). onLead: 리드 AI 바꾸기(모델은 기본값)
 */
export interface ChatDraft {
  projectId: string; provider: Provider; accountId?: string; model: string
  onModel: (model: string) => void; onLead: (provider: Provider, account?: { accountId: string }) => void
  create: (draftId?: string) => Promise<Conversation>; onCreated: (c: Conversation) => void
  sending?: boolean; onSending?: (sending: boolean) => void
}
type Prestart = { id: string | null; state: 'starting' | 'ready' | 'failed'; message?: string }

/** 보내기 뒤 입력창에 커서를 되돌릴지(새 대화가 만들어지면 화면이 새로 그려지므로 컴포넌트 밖에 둔다) */
let refocusInput = false
const ideContextPreference = (id: string) => 'hanul.codexIdeContext.' + id
function saveIdeContextPreference(key: string, enabled: boolean) {
  try {
    if (enabled) localStorage.removeItem(key)
    else localStorage.setItem(key, 'off')
  } catch { /* 현재 화면의 토글은 그대로 적용 */ }
}

const chips = (items: Attachment[], remove?: (index: number) => void, sent?: { conversationId: string; messageId: string; taskId?: string }) => <div className="attachment-chips">{items.map((a, i) => <div className="attachment-chip" title={a.path || t('chat:pastedImage')} key={`${a.path}-${i}`}>
  {sent && a.kind === 'image' ? <SentAttachmentImage {...sent} attachment={a} /> :
    a.thumbnail ? <img src={a.thumbnail} alt={a.name} /> : <span aria-hidden="true">{a.kind === 'folder' ? '📁' : '📄'}</span>}<span>{a.name}</span>{a.outside && <small>{t('chat:outsideProject')}</small>}
  {remove && <button type="button" aria-label={t('chat:removeAttachment', { name: a.name })} onClick={() => remove(i)}>✕</button>}
</div>)}</div>

// 공식 확장 스크롤 규칙: 움직임 줄이기 설정이면 즉시 이동
const reducedMotion = () => document.documentElement.dataset.motion === 'reduce'
// Claude 확장: 진행 중인 glide는 scrollend에서만 이어 간다.
const CLAUDE_GLIDE_MS = 2000
const CLAUDE_GLIDE_GAP = 50
function claudeScrollToBottom(body: HTMLElement, smooth: boolean, top = body.scrollHeight) {
  const scrollTop = body.scrollTop
  if (top - body.clientHeight - scrollTop <= 1) return null
  if (smooth && !reducedMotion()) {
    body.scrollTo({ top, behavior: 'smooth' })
    return { startedAt: Date.now(), scrollTop, reported: false }
  }
  body.scrollTo({ top, behavior: 'instant' })
  return null
}
// Codex 확장: 맨 아래로 이동은 260ms ease-out cubic, 24px 이하·움직임 줄이기면 즉시
const CODEX_JUMP_MS = 260
export function codexJumpOffset(distance: number, elapsedMs: number) {
  const s = Math.min(1, elapsedMs / CODEX_JUMP_MS)
  return distance * (1 - (1 - (1 - s) ** 3))
}
function codexJumpToBottom(body: HTMLElement, onEnd: () => void) {
  const distance = body.scrollHeight - body.clientHeight - body.scrollTop
  if (reducedMotion() || distance <= 24) {
    body.scrollTop = body.scrollHeight
    onEnd()
    return
  }
  const start = performance.now()
  const step = (now: number) => {
    const elapsed = now - start
    body.scrollTop = body.scrollHeight - body.clientHeight - codexJumpOffset(distance, elapsed)
    if (elapsed < CODEX_JUMP_MS) requestAnimationFrame(step)
    else onEnd()
  }
  requestAnimationFrame(step)
}

async function loadExplorerAttachment({ projectId, relPath }: ExplorerFile): Promise<Attachment[]> {
  const file = await api.invoke('fs.resolve', projectId, relPath)
  return api.invoke('attachments.paths', [file.absolutePath])
}

interface MiniChat {
  replyOpen: boolean
  toolPanel: MiniToolPanel
  onToolPanel: (panel: MiniToolPanel) => void
  projectId: string | null
  folded: boolean
  noAccount: boolean
  onDraftSending: (sending: boolean) => void
  onFold: (() => void) | null
  onResume?: () => void
  /** 메신저: 입력칸 아래 애드온·일정 버튼을 두지 않는다(위 탭이 대신함) */
  noTools?: boolean
  /** 메신저 방: 머리줄 하나(← 목록·제목·리드·완료·메뉴), 팀 표시 없음 */
  room?: {
    onBack: () => void; backDisabled?: boolean
    /** 방 메뉴 [새 창으로 열기] */
    onNewWindow?: () => void
    /** 대화가 없을 때 머리줄 제목(일정 방) */
    title?: string
    onComplete?: () => void
    onReopen?: () => void
    /** 방 맨 위(일정 알림 말풍선) */
    intro?: React.ReactNode
    remaining?: React.ReactNode
    afterMessages?: React.ReactNode
    workHint?: React.ReactNode
    scheduleStart?: { text: string; consume: () => void }
    /** 일정 알림 방 */
    notificationRoom?: boolean
    /** 보낼 글 앞에 이 방의 일정 알림을 붙인다 */
    prepare?: (text: string) => string | Promise<string>
    /** 있는 대화에 보낸 뒤(새 대화는 draft.onCreated가 맡는다) */
    onSent?: (conversationId: string) => void
    /** 입력칸 위 안내(사용자 메시지 수를 받는다) */
    aboveComposer?: (userMessages: number) => React.ReactNode
    /** 입력칸 대신 보일 줄(완료한 방·읽기 전용) */
    replaceComposer?: React.ReactNode
  }
}

export function ChatPanel({ conversation, conversationViewKey, onFile, draft = null, composerBuffer, empty, onNew, onOpen, getIdeContext, onRunningWorkerConversation, mini, headerActions, sendText }: {
  /** 애드온이 보내는 글: 이 대화에 바로 보낸다. 쓰던 글·첨부가 있으면 섞지 않고 거절한다 */
  sendText?: React.RefObject<((text: string) => Promise<boolean>) | null>
  conversation: Conversation | null; conversationViewKey: string | null; onFile: (file: string) => void; draft?: ChatDraft | null; empty?: React.ReactNode
  onNew?: () => void; onOpen?: (c: Conversation) => void; getIdeContext?: (projectId: string) => CodexIdeContext | undefined
  composerBuffer?: ChatComposerBuffer
  mini?: MiniChat
  headerActions?: React.ReactNode
  onRunningWorkerConversation?: (id: string | null) => void
  /** Git 탭 작업별 보기: 이 대화의 작업별 바꾼 파일과 팀원 카드로 가는 함수. 값이 바뀔 때만 부른다 */
}) {
  const statuses = useProviderStatuses()
  const [snapshot, setSnapshot] = useState<ChatSnapshot | null>(null)
  const previousView = useRef<{ id?: string; key: string | null } | null>(null)
  const [making, setMaking] = useComposerField(composerBuffer, 'making')
  const [input, setInput] = useComposerField(composerBuffer, 'input')
  const recalledPrompt = useRef<{ id: string; text: string } | null>(null)
  const appliedPrefill = useRef<{ target: string | null; text: string } | null>(null)
  const [attachments, setAttachments] = useComposerField(composerBuffer, 'attachments')
  const [leadUsagePrompt, setLeadUsagePrompt] = useComposerField(composerBuffer, 'leadUsagePrompt')
  const [teamMode, setTeamMode] = useState<TeamModeInfo | null>(null)
  const prompt = usagePrompt(teamMode?.phase)
  const [leadUsageBanner, setLeadUsageBanner] = useState<{ id: string; notice: LeadUsageNotice } | null>(null)
  const switchingSend = useRef(false)
  const [leadSwitching, setLeadSwitching] = useState(false)
  const leadTransitions = useLeadTransitions()
  const conversationId = conversation?.id
  const transition = conversationId ? leadTransitions.get(conversationId) : undefined
  const transitionLocked = !!transition || leadSwitching
  const transitionHintId = useId()
  const transitionFocus = useRef<string | null>(null)
  const [attaching, setAttaching] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const pendingAttachments = useRef(0)
  const attachmentQueue = useRef(Promise.resolve())
  const attachmentProject = conversation?.projectId ?? draft?.projectId
  const attach = useCallback((load: () => Promise<Attachment[]>) => {
    if (transitionLocked) return
    pendingAttachments.current++; setAttaching(true)
    attachmentQueue.current = attachmentQueue.current.then(async () => {
      try {
        const loaded = await load()
        const projectId = attachmentProject ?? (await api.invoke('basic.workspace')).projectId
        const next = await Promise.all(loaded.map(async a => ({ ...a, outside: a.path ? (await api.invoke('fs.resolve', projectId, a.path)).outside : false })))
        setAttachments(current => {
        const combined = [...current, ...next.filter(a => !a.path || !current.some(c => c.path === a.path))]
        if (combined.length > 20) { setError(t('chat:attachmentLimit')); return current }
        return combined
      }) } catch (e) { setError(errText(e)) }
    }).finally(() => { if (--pendingAttachments.current === 0) setAttaching(false) })
  }, [attachmentProject, transitionLocked])
  const workerView = useContext(AdvancedChat)
  useEffect(() => {
    if (!workerView) return
    const receive = (event: Event) => {
      const item = (event as CustomEvent<ExplorerFile>).detail
      if (item && item.projectId === attachmentProject && item.relPath) attach(() => loadExplorerAttachment(item))
    }
    window.addEventListener(EXPLORER_ATTACH_EVENT, receive)
    return () => window.removeEventListener(EXPLORER_ATTACH_EVENT, receive)
  }, [workerView, attachmentProject, attach])
  const attachLocalFiles = (files: File[]) => {
    const paths = files.map(file => api.pathForFile(file)).filter(Boolean)
    if (paths.length) attach(() => api.invoke('attachments.paths', paths))
  }
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const sendInFlight = useRef(false)
  // 본체가 대기 내용을 알리기 전까지 입력창 위에 제출한 글을 보인다.
  const [pendingSend, setPendingSend] = useState<string | null>(null)
  const [draftSubmission, setDraftSubmission] = useState<string | null>(null)
  const [permissionMode, setPermissionMode] = useState<ChatPermissionState>()
  const [changingPermission, setChangingPermission] = useState(false)
  const [loginNeeded, setLoginNeeded] = useState(false)
  const [switchTo, setSwitchTo] = useState<{ provider: Provider; model: string; account?: { accountId: string; name: string } } | null>(null)
  const [effort, setEffort] = useState('default')
  const [draftSettings, setDraftSettings] = useState<DraftSettings>({ model: 'default', effort: 'default' })
  const [ideContextChoice, setIdeContextChoice] = useState<{ key: string; enabled: boolean }>()
  // 공식 확장과 같게: 대화창이 800px 이상이면 Claude mod 패널을 오른쪽 칸(dock)에 붙이고, 칸 폭은 끌어서 바꾼다(200px~70%)
  const chatRoot = useRef<HTMLElement>(null)
  const [wide, setWide] = useState(false), [dockEl, setDockEl] = useState<HTMLDivElement | null>(null), [dockWidth, setDockWidth] = useState<number | null>(() => { try { const v = Number(localStorage.getItem('hanul.modDockWidth')); return v > 0 ? v : null } catch { return null } })
  useEffect(() => {
    const el = chatRoot.current
    if (!el) return
    const resize = () => { if (el.clientWidth) setWide(el.clientWidth >= 800) }
    const observer = new ResizeObserver(resize); observer.observe(el); resize()
    return () => observer.disconnect()
  }, [])
  // Codex 확장: 턴이 끝날 때 최종 답만 opacity .25→1(다시 열 때는 안 돎)
  const [finishedAnswerId, setFinishedAnswerId] = useState<string | null>(null)
  const wasActive = useRef(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const filePicker = useRef<HTMLInputElement>(null)
  const [mentionCaret, setMentionCaret] = useState<number | null>(null)
  const nextCaret = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (nextCaret.current === null) return
    inputRef.current?.setSelectionRange(nextCaret.current, nextCaret.current)
    nextCaret.current = null
  }, [input])
  // '/' 명령 목록: 리드 AI(대화 전에는 고른 AI)의 명령을 그 프로젝트 폴더 기준으로 읽는다
  const [commands, setCommands] = useState<SlashCommand[] | null>(null)
  const [paletteIndex, setPaletteIndex] = useState<number | null>(null)
  const [paletteClosedFor, setPaletteClosedFor] = useState<string | null>(null)
  // 워커별 진행 카드.
  const [cards, dispatchCard] = useReducer(progressReducer, [])
  const mounted = useRef(false)
  const refreshRef = useRef<(settings?: boolean) => Promise<void>>(async () => undefined)
  const awaitingDraftSnapshot = !!conversationId && !!draftSubmission
  const submittedText = pendingSend || (awaitingDraftSnapshot ? draftSubmission : null)
  const visiblePendingSends = snapshot?.pendingSends?.length ? snapshot.pendingSends : submittedText ? [submittedText] : []
  const leadAccountId = snapshot?.account?.id
  const leadProvider = snapshot?.account?.provider
  const { messages, active: turnActive, requestId, startedAt, sessionId, switching, thinking, progress } = snapshot ?? {}
  // 목록에서 고른 대화의 첫 스냅샷을 기다리는 동안: 0.3초 넘게 걸릴 때만 "불러오는 중"을 보인다
  const loadingKey = conversationId && !snapshot && !awaitingDraftSnapshot ? conversationId : null
  const showLoading = useDelayedKey(loadingKey, 300)
  const listedTitle = useListedTitle(conversation?.projectId, conversationId, workerView ? conversation?.leadAccountId : undefined)
  useEffect(() => {
    if (!loadingKey) return
    const started = performance.now()
    console.info(`[대화] ${loadingKey} 불러오기 시작`)
    return () => console.info(`[대화] ${loadingKey} 불러오기 끝 ${Math.round(performance.now() - started)}ms`)
  }, [loadingKey])
  const active = turnActive || sending || awaitingDraftSnapshot
  const preparingInput = !!snapshot?.workActivity?.preparing || (!snapshot?.workActivity?.lead && visiblePendingSends.length > 0 && (sending || awaitingDraftSnapshot))
  const leadActivity = preparingInput ? { ...snapshot?.workActivity, preparing: !visiblePendingSends.length, lead: false } : snapshot?.workActivity ?? { lead: !!turnActive && !switching }
  const leadResponding = !!turnActive && !switching && !preparingInput && !snapshot?.awaitingFirstUserEcho
  useEffect(() => {
    let current = true
    setPermissionMode(undefined)
    if (conversationId && leadAccountId && !snapshot?.switching) {
      void api.invoke('chat.permissionMode', conversationId).then(mode => {
        if (current) setPermissionMode(mode)
      }).catch(e => console.warn('[대화] 권한 읽기', errText(e)))
    }
    // AI가 스스로 모드를 바꿀 수 있다(예: Claude 계획 승인 뒤 plan → 이전 모드). 답이 끝날 때마다 실제 모드를 다시 읽는다
    const off = api.onChatEvent(({ conversationId: target, event }) => {
      if (!current || target !== conversationId || event.t !== 'idle' || !leadAccountId || snapshot?.switching) return
      void api.invoke('chat.permissionMode', conversationId).then(mode => { if (current) setPermissionMode(mode) })
        .catch(e => console.warn('[대화] 권한 다시 읽기', errText(e)))
    })
    return () => { current = false; off() }
  }, [conversationId, leadAccountId, snapshot?.switching])
  const leadStatus = statuses.find(s => s.provider === (snapshot?.account?.provider ?? draft?.provider))
  useEffect(() => {
    if (!(snapshot?.account || draft)) return
    const frame = requestAnimationFrame(() => {
      performance.mark('hanul.input-ready')
      console.info('[화면] 입력 준비됨')
      void api.invoke('ai.startChecks').catch(e => setError(errText(e)))
    })
    return () => cancelAnimationFrame(frame)
  }, [!!snapshot?.account, !!draft])
  // 새 대화 화면: 고른 리드를 그 폴더에서 바로 띄워 두고 "연결 중"을 보인다(조건이 바뀌거나 떠나면 닫는다)
  const [prestart, setPrestart] = useState<Prestart | null>(null)
  const draftIdRef = useRef<string | null>(null)
  const draftKey = !conversation && draft ? `${draft.projectId}|${draft.provider}|${draft.accountId ?? ''}` : null
  const draftSendingElsewhere = !!draft?.sending && !sending
  useEffect(() => {
    if (!draftKey || !draft || draftSendingElsewhere) { setPrestart(null); return }
    let alive = true
    let id: string | null = null
    const started = performance.now()
    setPrestart({ id: null, state: 'starting' })
    const off = api.onChatEvent(({ conversationId: target, event }) => {
      if (!alive || !id || target !== id || event.t !== 'ready') return
      console.info(`[대화] 미리 띄운 리드 ${event.ok ? '준비됨' : '실패'} ${Math.round(performance.now() - started)}ms`)
      setPrestart({ id, state: event.ok ? 'ready' : 'failed', message: event.message })
    })
    // 짧게 기다렸다 띄운다: 화면이 바로 다시 그려지거나 조건을 연달아 바꿀 때 프로세스를 헛되이 띄우지 않게
    const timer = setTimeout(() => {
      console.info(`[대화] 리드 미리 띄우기 ${draft.provider} (${draft.model})`)
      void api.invoke('draft.prestart', draft.projectId, draft.provider, draft.model, draft.accountId).then(r => {
        if (!alive) { void api.invoke('draft.stop', r.draftId).catch(() => undefined); return }
        id = r.draftId; draftIdRef.current = r.draftId
        setPrestart({ id, state: r.ready ? 'ready' : 'starting' })
      }).catch(e => { console.error('[대화] 미리 띄우기 오류', e); if (alive) setPrestart({ id: null, state: 'failed', message: errText(e) }) })
    }, 150)
    return () => {
      alive = false; clearTimeout(timer); off()
      if (draftIdRef.current === id) draftIdRef.current = null
      // 보내서 대화가 됐으면 본체가 이미 넘겨받았으므로 이 멈춤은 아무 일도 하지 않는다
      if (id) void api.invoke('draft.stop', id).catch(() => undefined)
    }
  }, [draftKey, draftSendingElsewhere])
  useEffect(() => {
    let alive = true
    let latestVersion = 0
    mounted.current = true
    const sameConversation = conversationViewKey !== null && previousView.current?.key === conversationViewKey
    // 어느 번호든(초안→첫 턴·번호 변경·다른 세션 선택) 이 번호의 첫 스냅샷을 받기 전에는 화면에 남은 이전 본문·모델·노력·갱신 번호를 고치지 않는다.
    // 갱신 번호도 이 번호 안에서만 비교한다(첫 스냅샷이 그 전 갱신을 모두 담는다)
    let adopted = false
    if (sameConversation && previousView.current?.id !== conversationId) console.info(`[대화] ${conversationId} 번호 변경 후 스냅샷 다시 읽기 (화면 유지)`)
    previousView.current = { id: conversationId, key: conversationViewKey }
    // 되돌리기로 이 대화(또는 새 대화 화면)를 열었으면 그 메시지 글을 입력창에 다시 넣는다(VS Code 확장과 같음)
    if (!sameConversation && !awaitingDraftSnapshot) {
      setLeadSwitching(false)
      const target = conversationId ?? null
      recalledPrompt.current = null
      if (!appliedPrefill.current || appliedPrefill.current.target !== target) appliedPrefill.current = { target, text: takePrefill(target) }
      setSendNowMessage(undefined); setSendingId(undefined)
      setTeamMode(null); setSnapshot(null); setError(''); setSwitchTo(null); setCodexRemoteOpen(false); setCommandMenuOpen(false)
      if (!switchingSend.current) {
        if (!composerBuffer || appliedPrefill.current.text) setInput(appliedPrefill.current.text)
        setSending(false)
      }
      if (!switchingSend.current && externalSend.current?.waiting) closeLeadUsage()
      else if (!composerBuffer) setLeadUsagePrompt(null)
      setPendingSend(null)
    }
    if (!conversationId) return () => { mounted.current = false }
    let requested = 0
    let pending: Promise<void> | null = null
    let settingsRequest = 0
    // Codex는 설정을 처음 열 때·포커스(외부 설정 변경)·설정/리드 변경 때만 읽는다(턴 끝은 본체가 읽어 스냅샷에 담는다). Claude는 그대로 매번
    let settingsDue = true
    let historyCheckDue = true
    let provider: string | undefined
    let account: string | undefined
    const refresh = (settings = false, recheckHistory = false): Promise<void> => {
      requested++
      if (settings) settingsDue = true
      if (recheckHistory) historyCheckDue = true
      if (pending) return pending
      pending = (async () => {
        while (alive) {
          const request = requested
          const readSettings = settingsDue || provider !== 'codex'
          settingsDue = false
          const settingsVersion = readSettings ? ++settingsRequest : settingsRequest
          if (readSettings) void api.invoke('chat.refreshSettings', conversationId).then(settings => {
            // 늦게 온 이전 계정·요청의 응답은 새 상태를 덮지 않는다
            if (!alive || settingsVersion !== settingsRequest) return
            // 첫 화면의 모델과 생각 깊이는 같은 스냅샷에서 가져온다
            if (!adopted) return
            setEffort(settings.effort)
            if (provider === 'codex') setSnapshot(s => s && s.account?.id === account ? { ...s, model: settings.model, effort: settings.effort } : s)
          }).catch(e => { if (alive && settingsVersion === settingsRequest) console.warn('[대화] 설정 읽기 오류', errText(e)) })
          const checkHistory = historyCheckDue
          historyCheckDue = false
          const result = await api.invoke('chat.snapshot', conversationId, checkHistory)
          if (!alive) return
          if (result.account?.id !== account) {
            // 리드 계정이 바뀌면 이전 계정의 설정 응답을 버리고 새 계정 설정을 바로 읽는다
            const changed = account !== undefined || provider !== undefined
            account = result.account?.id; provider = result.account?.provider
            if (changed && provider === 'codex') { settingsRequest++; settingsDue = true; continue }
          }
          if (request !== requested) continue
          // 이 번호의 첫 스냅샷이 이미 받은 갱신보다 낡았으면(실제 경합) 화면을 아직 넘겨받지 않았으므로 한 번 더 읽는다
          if (result.version < latestVersion) { if (adopted) return; continue }
          const first = !adopted
          // 첫 화면과 이후 Codex 갱신은 본체가 읽어 둔 생각 깊이를 표시한다
          if (first || (provider === 'codex' && result.effort)) setEffort(result.effort ?? 'default')
          if (provider !== 'claude') setPendingSend(null)
          else if (result.pendingSends?.length || !sendInFlight.current) setPendingSend(null)
          adopted = true
          setLeadSwitching(!!result.leadSwitching)
          setSnapshot(current => {
            if (!current || first) return result
            if (result.version < current.version) return current
            const messages = sameTranscriptMessages(current.messages, result.messages) ? current.messages : result.messages
            return { ...result, messages }
          })
          if (awaitingDraftSnapshot) setDraftSubmission(null)
          return
        }
      })().finally(() => { pending = null })
      return pending
    }
    refreshRef.current = refresh
    const off = api.onChatEvent(message => {
      const { conversationId: id, event, version, claudePendingInput, leadSwitching } = message
      if (event.t === 'titleChanged') return
      if (id !== conversationId || (event.t === 'leadTransition' && event.phase === 'moved')) return
      if (event.t === 'notice' && event.kind === 'mcp/open') { setMcpOpen(true); return }
      if (event.t === 'notice' && event.kind === 'thread/fork' && event.detail) {
        onOpen?.(JSON.parse(event.detail))
        return
      }
      if (consumeWorkerEvent(message, dispatchCard)) return
      // 번호 바꾸기 알림은 App이 처리하고, 새 번호의 갱신 번호가 실려 오므로 이 번호의 비교에 넣지 않는다
      if (event.t === 'rekeyed') {
        if (leadSwitching !== undefined) setLeadSwitching(leadSwitching)
        return
      }
      if (leadSwitching !== undefined && version >= latestVersion) setLeadSwitching(leadSwitching)
      latestVersion = Math.max(latestVersion, version)
      if (event.t === 'leadTransition') {
        if (event.phase === 'started') {
          setSendNowMessage(undefined); setSendingId(undefined)
          transitionFocus.current = conversationViewKey
          setError(''); setSwitchTo(null); setStylesOpen(false); setCommandMenuOpen(false)
        }
        else if (adopted) setSnapshot(s => s && version >= s.version ? { ...s, version, active: false, switching: false, leadSwitching: false } : s)
        return
      }
      if (event.t === 'refresh') { void refresh().catch(e => alive && setError(errText(e))); return }
      if (event.t === 'unsent') {
        setPendingSend(null)
        restoreSubmittedInput(event.text, event.attachments)
        setError(t('chat:notSent'))
        return
      }
      if (event.t === 'pendingInput' && claudePendingInput?.pendingSends.length) setPendingSend(null)
      if (event.t === 'user' && event.acknowledged) setSendNowMessage(undefined)
      if ((event.t === 'user' && event.acknowledged) || event.t === 'inputSettled' || event.t === 'error' ||
        (event.t === 'idle' && !sendInFlight.current)) setPendingSend(null)
      if (event.t === 'idle') {
        setSendNowMessage(undefined)
        setCommands(null)
        if (adopted) setSnapshot(s => s && version > s.version ? { ...s, version, active: false, pendingSends: [], queuedInputs: undefined, sendNow: undefined, ...claudePendingInput, awaitingFirstUserEcho: false } : s)
        void refresh(provider !== 'codex').catch(e => alive && setError(errText(e)))
        return
      }
      // 사용자 되돌림은 본체에서 첨부와 워커 결과 형식을 해석한다.
      if (event.t === 'user' && !event.display) { void refresh().catch(e => alive && setError(errText(e))); return }
      if (event.t === 'error') { setError(event.message); if (event.code === 'not_logged_in') setLoginNeeded(true) }
      if (!adopted) return
      setSnapshot(current => {
        if (!current || version <= current.version) return current
        const s = { ...current, ...(claudePendingInput && { queuedInputs: undefined, sendNow: undefined, ...claudePendingInput }), awaitingFirstUserEcho: message.awaitingFirstUserEcho ?? current.awaitingFirstUserEcho }
        if (event.t === 'user') return {
          ...s, version, active: true, pendingSends: event.pendingSends ?? [], requestId: event.requestId,
          messages: applyEchoMessages(s.messages, event.display ?? [], event.beforeId)
        }
        if (event.t === 'error') return { ...s, version, pendingSends: claudePendingInput?.pendingSends ?? [] }
        if (event.t === 'inputSettled') return { ...s, version, pendingSends: event.pendingSends ?? [] }
        if (event.t === 'workActivity') return { ...s, version, workActivity: event.activity }
        if (event.t === 'suggestion') return { ...s, version, suggestion: event.text }
        if (event.t === 'context') return { ...s, version, context: event.context }
        if (event.t === 'text' || event.t === 'reply' || event.t === 'activity' || event.t === 'toolOutput' && event.append && s.account?.provider === 'codex') return {
          ...s, version, active: true, messages: applyTranscriptEvent(s.messages, event, s.account?.id ?? null, s.account?.provider ?? null)
        }
        if (event.t === 'notice') return { ...s, version, active: true, progress: noticeLine(event) }
        if (event.t === 'thinking') return { ...s, version, active: true, thinking: ((s.thinking ?? '') + (event.section && s.thinking ? '\n\n' : '') + event.delta).slice(-20000) }
        return { ...s, version }
      })
    })
    const focus = () => {
      // 명시 포커스: Codex는 외부 변경을 공식 목록으로 확인한다(바뀌면 refresh 알림이 온다)
      if (provider === 'codex') void api.invoke('chat.revalidate', conversationId).catch(e => console.warn('[대화] 외부 변경 확인 오류', errText(e)))
      void refresh(true, true).catch(e => alive && setError(errText(e)))
    }
    window.addEventListener('focus', focus)
    void refresh().catch(e => alive && setError(errText(e)))
    return () => { alive = false; mounted.current = false; off(); window.removeEventListener('focus', focus) }
  }, [conversationId])
  const { view: workerTabs, change: changeWorkerTab } = useWorkerTabs(workerView ? conversationId : undefined, setError)
  const subagents = useMemo(() => subagentTasks(messages), [messages])
  const [workerSubagents, setWorkerSubagents] = useState<SubagentTask[]>([])
  const [subagentId, setSubagentId] = useState<string>()
  const selectedSubagent = subagents.find(task => task.id === subagentId) ??
    workerSubagents.find(task => task.id === subagentId && task.workerTaskId === workerTabs?.tabs.selected)
  const closeSubagent = useCallback(() => setSubagentId(undefined), [])
  const workerTasks = useStableWorkerTasks(workerTabs?.tasks)
  const runningWorkerConversation = workerTasks?.some(task => task.status === 'running') ? conversationId ?? null : null
  useEffect(() => {
    onRunningWorkerConversation?.(runningWorkerConversation)
  }, [onRunningWorkerConversation, runningWorkerConversation])
  const selectedWorker = workerTasks?.find(task => task.id === workerTabs?.tabs.selected)
  const [jumpTaskId, setJumpTaskId] = useState<string | null>(null)
  const timeline = useMemo(() => transcriptTimeline(messages, workerTasks), [messages, workerTasks])
  const jumpIndex = jumpTaskId ? timeline?.findIndex(message => message.kind === 'task_dispatch' && message.taskId === jumpTaskId) : undefined
  const bindQuestionSlot = useCallback((slot: HTMLDivElement | null) => {
    setQuestionSlot(slot, inputRef)
    if (!slot) return
    // 리드와 팀원 기록이 함께 쓰는 질문 창의 높이를 대화 끝 여백에 반영한다.
    const container = slot.parentElement!
    const observer = new ResizeObserver(([entry]) => {
      const height = entry.contentRect.height
      container.toggleAttribute('data-under-card', height > 0)
      container.style.setProperty('--question-height', `${height}px`)
    })
    observer.observe(slot)
    return () => {
      observer.disconnect()
      container.removeAttribute('data-under-card')
      container.style.removeProperty('--question-height')
      setQuestionSlot(null)
    }
  }, [])
  const { chatBody, chatContent, followsLatest, setHasNewContent, claudeSentAt, claudeGlide, scrollHandlers, latestButton, historyStart, olderButton } =
    useTranscriptScroll(conversationId, timeline, cards, leadProvider, !selectedWorker && !selectedSubagent, turnActive, thinking, progress, workerTasks, jumpIndex)
  useLayoutEffect(() => {
    wasActive.current = false
    setFinishedAnswerId(null)
    setJumpTaskId(null)
    closeSubagent()
  }, [conversationId, closeSubagent])
  useLayoutEffect(() => {
    if (selectedWorker || !jumpTaskId) return
    const card = chatBody.current?.querySelector(`[data-task-dispatch="${CSS.escape(jumpTaskId)}"]`)
    if (!card) return
    followsLatest.current = false
    claudeGlide.current = null
    claudeSentAt.current = 0
    card.scrollIntoView({ block: 'center', behavior: 'instant' })
    card.querySelector('button')?.focus({ preventScroll: true })
    setJumpTaskId(null)
  }, [selectedWorker, jumpTaskId, timeline, historyStart])
  useEffect(() => {
    if (wasActive.current && !turnActive && leadProvider === 'codex') {
      setFinishedAnswerId(messages?.findLast(message => message.role === 'lead' && !message.activity && message.text.trim())?.id ?? null)
    }
    wasActive.current = !!turnActive
  }, [turnActive, leadProvider, messages])
  // 리드 계정이 지워진 대화를 다시 열면 새 리드를 고르게 한다(한 번만)
  const askedLead = useRef(false)
  useEffect(() => {
    if (conversation && snapshot && !snapshot.account && !snapshot.switching && !askedLead.current) { askedLead.current = true; setSwitchTo({ provider: 'claude', model: 'default' }) }
  }, [conversation, snapshot])
  const commandProvider = snapshot?.account?.provider ?? (!conversation ? draft?.provider : undefined)
  const commandProject = conversation?.projectId ?? draft?.projectId
  const ideKey = ideContextPreference(conversation?.id ?? 'draft.' + commandProject)
  const ideContextDefault = useMemo(() => {
    try { return localStorage.getItem(ideKey) !== 'off' } catch { return true }
  }, [ideKey])
  const ideContextOn = ideContextChoice?.key === ideKey ? ideContextChoice.enabled : ideContextDefault
  const ideContextAvailable = commandProvider === 'codex' && !!getIdeContext &&
    (conversation ? snapshot?.ideContextAvailable === true : draftSettings.ideContextAvailable === true)
  const setIdeContext = (enabled: boolean) => {
    setIdeContextChoice({ key: ideKey, enabled })
    saveIdeContextPreference(ideKey, enabled)
  }
  const [claudeOptions, setClaudeOptions] = useState<import('@shared/ipc-types').ClaudeComposerOptions>({})
  const [stylesOpen, setStylesOpen] = useState(false)
  const [commandMenuOpen, setCommandMenuOpen] = useState(false)
  const [styleChanging, setStyleChanging] = useState(false)
  const composerId = conversationId ?? prestart?.id
  useEffect(() => {
    let alive = true
    setClaudeOptions({}); setStylesOpen(false)
    if (commandProvider !== 'claude' || !composerId || (!conversationId && prestart?.state !== 'ready')) return
    const refresh = () => { void api.invoke('chat.claudeOptions', composerId).then(value => { if (alive) setClaudeOptions(value) }).catch(e => { if (alive) setError(errText(e)) }) }
    refresh()
    const off = api.onChatEvent(({ conversationId: id, event }) => { if (id === composerId && (event.t === 'idle' || event.t === 'ready')) refresh() })
    window.addEventListener('focus', refresh)
    return () => { alive = false; off(); window.removeEventListener('focus', refresh) }
  }, [composerId, commandProvider, prestart?.state])
  const mention = commandProvider === 'claude' && !commandMenuOpen && !stylesOpen ? claudeMentionAt(input, mentionCaret ?? input.length) : undefined
  const mentionQuery = mention?.query ?? null
  const query = mentionQuery ?? paletteQuery(input) ?? (commandMenuOpen ? '' : null)
  const paletteWanted = commandMenuOpen || (query !== null && paletteClosedFor !== input)
  const [mentionFiles, setMentionFiles] = useState<{ project: string; query: string; files: ClaudeFileMention[]; failed?: boolean }>()
  const currentFiles = mentionFiles?.project === commandProject && mentionFiles?.query === mentionQuery ? mentionFiles : undefined
  const mentionLoading = !!commandProject && mentionQuery !== null && !currentFiles
  useEffect(() => {
    if (!paletteWanted || mentionQuery === null || !commandProject) { setMentionFiles(undefined); return }
    let current = true
    const timer = setTimeout(() => {
      void api.invoke('fs.mentions', commandProject, mentionQuery).then(files => {
        if (current) setMentionFiles({ project: commandProject, query: mentionQuery, files: files.filter(file => !!formatClaudeFileMention(file.path)) })
      }).catch(error => {
        console.warn('[멘션] 파일 검색 실패', errText(error))
        if (current) setMentionFiles({ project: commandProject, query: mentionQuery, files: [], failed: true })
      })
    }, 200)
    return () => { current = false; clearTimeout(timer) }
  }, [commandProject, mentionQuery, paletteWanted])
  useEffect(() => { setCommands(null); setCommandMenuOpen(false) }, [commandProvider, commandProject])
  useEffect(() => {
    if (!paletteWanted || mentionQuery !== null || commands || !commandProvider || !commandProject) return
    let alive = true
    const started = performance.now()
    void api.invoke('commands.list', commandProvider, commandProject).then(list => {
      console.info(`[명령] 목록 ${list.length}개 ${Math.round(performance.now() - started)}ms`)
      if (alive) setCommands(withHanulActions(list))
    }).catch(e => { console.warn('[명령] 목록 오류 count=0', e); if (alive) setCommands(withHanulActions([])) })
    return () => { alive = false }
  }, [paletteWanted, commands, commandProvider, commandProject, mentionQuery])
  const rcState = snapshot?.remoteControl ?? { status: 'disconnected' as const }
  const rcOffered = (commandProvider === 'claude' || commandProvider === 'codex') && !!conversationId && remoteControlOffered(snapshot?.remoteControlAvailable, rcState)
  const rcCommands: SlashCommand[] = rcOffered ? (commandProvider === 'codex' ? ['rc'] : ['remote-control', 'rc']).map(name => ({ name, source: 'hanul', description: 'Remote Control' })) : []
  const [codexRemoteOpen, setCodexRemoteOpen] = useState(false)
  const toggleRemote = () => { if (commandProvider === 'codex') { setInput(''); setCodexRemoteOpen(true); return } if (conversationId) { setInput(''); void api.invoke('chat.remoteControl', conversationId).catch(e => setError(errText(e))) } }
  const officialCommands = [...(commands ?? []).filter(c => !rcCommands.some(rc => rc.name === c.name)), ...rcCommands]
  if (ideContextAvailable && !officialCommands.some(c => c.name === 'ide')) officialCommands.push({
    name: 'ide', source: 'hanul', description: ideContextOn ? t('chat:disableIde') : t('chat:ideDescription'),
  })
  const matches: PaletteItem[] = stylesOpen ? outputStyleCommands(claudeOptions.outputStyles ?? []) : !paletteWanted ? []
    : mentionQuery !== null ? [...(currentFiles?.files ?? []), ...filterCommands(agentCommands(claudeOptions.agents ?? []), mentionQuery)]
    : filterCommands(commandProvider === 'claude' ? withOutputStyles(officialCommands, claudeOptions.outputStyles) : officialCommands, query ?? '')
  const paletteOpen = !transitionLocked && (stylesOpen || paletteWanted && !!commandProvider)
  const slashPalette = !stylesOpen && mentionQuery === null
  const selectedIndex = paletteIndex ?? (slashPalette && commandProvider === 'claude' &&
    (!matches[0] || !claudeCommandHighlight(query ?? '', matches[0].name)) ? -1 : 0)
  useEffect(() => { if (!stylesOpen) setPaletteIndex(null) }, [query, stylesOpen, commandProvider])
  const closeComposerPalette = () => {
    setStylesOpen(false)
    setCommandMenuOpen(false)
    setPaletteClosedFor(input)
  }
  const toggleCommandMenu = () => {
    const closing = paletteOpen && slashPalette
    setStylesOpen(false)
    setCommandMenuOpen(!closing)
    setPaletteClosedFor(closing ? input : null)
    setPaletteIndex(null)
    inputRef.current?.focus()
  }
  const setMentionDraft = (text: string, cursor: number) => {
    inputRef.current?.focus()
    setMentionCaret(cursor)
    if (text === input) inputRef.current?.setSelectionRange(cursor, cursor)
    else { nextCaret.current = cursor; setInput(text) }
  }
  const startFileMention = () => {
    const separator = input && !/\s$/.test(input) ? ' ' : ''
    setStylesOpen(false)
    setCommandMenuOpen(false)
    setPaletteClosedFor(null)
    const text = input + separator + '@'
    setMentionDraft(text, text.length)
  }
  const [resumeOpen, setResumeOpen] = useState(false)
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [mcpOpen, setMcpOpen] = useState(false)
  const mcpDismiss = useBackdropDismiss(() => setMcpOpen(false), { open: mcpOpen })
  // Remote Control 팝업: 바깥 누르기·Esc로 바로 닫는다(여는 버튼은 안쪽으로 본다)
  useMenuDismiss(codexRemoteOpen, () => setCodexRemoteOpen(false), '.rc-menu, .rc-pill')
  useEffect(() => {
    if (!mcpOpen) return
    const previous = document.activeElement as HTMLElement | null
    document.querySelector<HTMLElement>('.mcp-dialog')?.focus()
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); mcpDismiss.request() }
    }
    window.addEventListener('keydown', keydown, true)
    return () => { window.removeEventListener('keydown', keydown, true); previous?.focus() }
  }, [mcpOpen])
  const runAction = (name: string) => {
    console.info(`[명령] 한울 동작 /${name}`)
    if (name === 'resume') { setInput(''); setResumeOpen(true) }
  }
  const openStyles = () => {
    setInput(''); setStylesOpen(true)
    setPaletteIndex(Math.max(0, claudeOptions.outputStyles?.indexOf(claudeOptions.outputStyle ?? '') ?? 0))
  }
  const runPick = (command: PaletteItem, keyboard?: 'insert' | 'select') => {
    if (transitionLocked) return
    setCommandMenuOpen(false)
    if (mention && ('path' in command || command.source === 'claude-agent')) {
      const token = 'path' in command ? formatClaudeFileMention(command.path) : command.insert?.trimEnd()
      if (!token) return
      const browse = 'path' in command && command.type === 'directory' && keyboard !== 'select'
      const { text, cursor } = replaceClaudeMention(input, mention, token, browse)
      setPaletteClosedFor(browse ? null : text)
      setPaletteIndex(null)
      setMentionDraft(text, cursor)
      return
    }
    if ('path' in command) return
    if (ideContextAvailable && command.name === 'ide') {
      setIdeContext(!ideContextOn)
      setInput(''); inputRef.current?.focus()
      return
    }
    if (keyboard === 'insert') {
      const text = command.insert ?? `/${command.name} `
      setInput(text); setPaletteClosedFor(text); inputRef.current?.focus()
      return
    }
    if (stylesOpen) {
      if (!composerId || styleChanging) return
      setStyleChanging(true); setError('')
      void api.invoke('chat.claudeOptions', composerId, command.name).then(value => {
        setClaudeOptions(value); setStylesOpen(false); inputRef.current?.focus()
      }).catch(e => setError(errText(e))).finally(() => setStyleChanging(false))
      return
    }
    if (rcCommands.some(c => c.name === command.name)) { toggleRemote(); return }
    const action = pickCommand(command)
    console.info(`[명령] 고름 /${command.name}`)
    if (commandProvider === 'claude' && command.name === 'output-style' && claudeOptions.outputStyles?.length) { openStyles(); return }
    if (opensPluginsSettings(`/${command.name}`, commandProvider)) { setInput(''); setPluginsOpen(true); return }
    if (opensMcpSettings(`/${command.name}`, commandProvider)) { setInput(''); setMcpOpen(true); return }
    if (action.kind === 'action') { runAction(action.name); return }
    if (keyboard === 'select' && command.source !== 'codex-skill') { void send(false, undefined, action.text.trimEnd()); return }
    setInput(action.text); setPaletteClosedFor(action.text); inputRef.current?.focus()
  }
  const draftInput = input
  const draftAttachments = attachments
  const restoreSubmittedInput = (text: string, items?: Attachment[]) => {
    setInput(current => restoreInputText(items ? splitScheduleReply(text).text : text, current))
    if (items?.length) setAttachments(current => restoreInputAttachments(items, current))
  }
  type ExternalSend = { text: string; resolve: (sent: boolean) => void; waiting: boolean }
  const externalSend = useRef<ExternalSend | null>(null)
  const finishExternal = (pending: ExternalSend, sent: boolean) => {
    if (externalSend.current !== pending) return
    externalSend.current = null
    pending.resolve(sent)
  }
  const closeLeadUsage = () => {
    const pending = externalSend.current
    if (pending?.waiting) finishExternal(pending, false)
    else if (leadUsagePrompt?.submitted) restoreSubmittedInput(leadUsagePrompt.submitted.text)
    setLeadUsagePrompt(null)
  }
  useLayoutEffect(() => () => {
    const pending = externalSend.current
    // 보내는 중이면 실제 전송 결과로 끝낸다
    if (!pending?.waiting) return
    if (composerBuffer) setLeadUsagePrompt(null)
    finishExternal(pending, false)
  }, [composerBuffer])
  useLayoutEffect(() => {
    if (prompt === 'lead') return
    if (leadUsagePrompt) closeLeadUsage()
    if (leadUsageBanner) setLeadUsageBanner(null)
  }, [prompt, leadUsagePrompt, leadUsageBanner])
  const [sendingId, setSendingId] = useState<string>()
  const [sendNowMessage, setSendNowMessage] = useState<string>()
  const inputSession = useRef({ conversationId, sessionId })
  inputSession.current = { conversationId, sessionId }
  const sendNow = async (id: string) => {
    if (!conversationId) return
    setSendingId(id)
    setSendNowMessage(undefined)
    setError('')
    try {
      const message = await api.invoke('chat.sendNow', conversationId, id, sessionId)
      if (mounted.current && inputSession.current.conversationId === conversationId && inputSession.current.sessionId === sessionId) {
        setSendNowMessage(message)
      }
    } catch (error) {
      if (mounted.current && inputSession.current.conversationId === conversationId && inputSession.current.sessionId === sessionId) setError(errText(error))
    } finally {
      setSendingId(current => current === id ? undefined : current)
    }
  }
  const takeBack = async (id: string, edit: boolean) => {
    if (!conversationId) return
    try {
      const restored = await api.invoke('chat.cancelFollowup', conversationId, id, edit, sessionId)
      if (restored && inputSession.current.conversationId === conversationId && inputSession.current.sessionId === sessionId && (mounted.current || composerBuffer)) {
        restoreSubmittedInput(restored.text, restored.attachments)
      }
    } catch (error) {
      if (mounted.current && inputSession.current.conversationId === conversationId && inputSession.current.sessionId === sessionId) setError(errText(error))
    }
  }
  const send = async (invertFollowup = false, choice?: LeadUsageChoice, input = draftInput, pending?: ExternalSend) => {
    if (transitionLocked || sendInFlight.current || (!conversationId && draft?.sending) || (leadUsagePrompt && !choice)) return false
    const submitted = choice ? leadUsagePrompt?.submitted : undefined
    const attachments = submitted?.attachments ?? draftAttachments
    if (ideContextAvailable && input.trim().toLowerCase() === '/ide') {
      setIdeContext(!ideContextOn)
      setInput(''); inputRef.current?.focus()
      return false
    }
    if (!attachments.length && opensPluginsSettings(input, commandProvider)) { setInput(''); setPluginsOpen(true); return false }
    if (rcCommands.some(c => input.trim() === `/${c.name}`)) { toggleRemote(); return false }
    if ((!input.trim() && !attachments.length) || snapshot?.switching || attaching || changingPermission) return false
    if (!conversationId && !draft) return false
    if (!attachments.length && opensMcpSettings(input, commandProvider)) { setInput(''); setMcpOpen(true); return false }
    if (commandProvider === 'claude' && input.trim() === '/output-style' && claudeOptions.outputStyles?.length) { openStyles(); return false }
    let available = commands
    if (!attachments.length && input.trim() === '/resume' && !available && commandProvider && commandProject) {
      available = withHanulActions(await api.invoke('commands.list', commandProvider, commandProject).catch(() => []))
      setCommands(available)
    }
    const action = attachments.length ? null : hanulAction(input, available)
    if (action) { runAction(action); return false }
    if (sendInFlight.current) return false
    if (pending) pending.waiting = false
    sendInFlight.current = true
    // Claude can show a queued send while chat.send is still waiting for a turn boundary.
    const clearOnSubmit = !choice && commandProvider === 'claude'
    const inputTaken = clearOnSubmit || !!submitted || !!pending
    const sendingView = appliedPrefill.current
    const isSendingView = () => mounted.current && (switchingSend.current || appliedPrefill.current === sendingView)
    const miniDraft = !conversationId ? mini : undefined
    const onDraftSending = !conversationId ? draft?.onSending : undefined
    onDraftSending?.(true)
    const miniStarted = performance.now()
    if (miniDraft) {
      console.info('[미니] 새 대화 보내기 시작')
      miniDraft.onDraftSending(true)
    }
    setLeadUsagePrompt(null)
    setLeadUsageBanner(null)
    switchingSend.current = choice?.action === 'switch'
    setSending(true); setError(''); setSendNowMessage(undefined)
    if (clearOnSubmit) setInput(current => current === draftInput ? '' : current)
    setSnapshot(s => s?.suggestion ? { ...s, suggestion: undefined } : s)
    refocusInput = true
    console.info('[대화] 보내기')
    const pendingText = input.trim() || t('chat:attachmentCount', { count: attachments.length })
    if (!invertFollowup || !conversationId) setPendingSend(pendingText)
    let accepted = false
    try {
      const ideContext = ideContextAvailable && ideContextOn && commandProject ? getIdeContext?.(commandProject) : undefined
      const created = !conversationId && draft ? await draft.create(draftIdRef.current ?? undefined) : null
      const id = conversationId ?? created?.id
      if (!id) throw new Error(t('chat:noConversationId'))
      const outgoing = mini?.room?.prepare ? await mini.room.prepare(input) : input
      const result = await api.invoke('chat.send', id, composeAddon(outgoing, making), attachments, invertFollowup, choice, ideContext)
      accepted = result.sent
      if (accepted) setMaking(null)
      if (miniDraft) console.info(`[미니] 새 대화 ${result.sent ? '보내기 완료' : '선택 대기'} ${Math.round(performance.now() - miniStarted)}ms`)
      const newConversation = created && { ...created, id: result.id, ...(result.account && { provider: result.account.provider, leadAccountId: result.account.id }) }
      if (!isSendingView()) {
        if (composerBuffer && !pending) {
          if (result.sent) {
            if (!inputTaken) setInput(current => current === draftInput ? '' : current)
            setAttachments(current => current.filter(item => !attachments.includes(item)))
          } else if (result.notice) {
            setLeadUsagePrompt({ notice: result.notice, submitted: inputTaken ? { text: input, attachments } : undefined })
          } else if (inputTaken) restoreSubmittedInput(input)
        }
        if (result.sent && newConversation && draft?.onSending) {
          if (draft.provider === 'codex') saveIdeContextPreference(ideContextPreference(result.id), ideContextOn)
          draft.onCreated(newConversation)
        }
        return accepted
      }
      if (!result.sent) {
        setPendingSend(null)
        if (!inputTaken) setInput(current => current === draftInput ? input : current)
        if (result.notice) {
          if (pending) pending.waiting = true
          setLeadUsagePrompt({ notice: result.notice, submitted: inputTaken ? { text: input, attachments } : undefined })
        } else if (inputTaken) restoreSubmittedInput(input)
        return accepted
      }
      if (result.notice) setLeadUsageBanner({ id: result.id, notice: result.notice })
      if (!created) mini?.room?.onSent?.(result.id)
      if (newConversation && draft) {
        if (draft.provider === 'codex') {
          saveIdeContextPreference(ideContextPreference(result.id), ideContextOn)
          saveIdeContextPreference(ideKey, true)
          setIdeContextChoice(undefined)
        }
        if (!inputTaken) setInput(current => current === draftInput ? '' : current)
        setAttachments(current => current.filter(item => !attachments.includes(item)))
        setDraftSubmission(pendingText)
        draft.onCreated(newConversation)
        return accepted
      }
      if (mounted.current) {
        followsLatest.current = true
        setHasNewContent(false)
        const body = chatBody.current
        if (body && leadProvider === 'claude') {
          // The official echo can arrive after chat.send returns.
          claudeSentAt.current = Date.now()
          claudeGlide.current ??= claudeScrollToBottom(body, true)
        }
        else if (body) body.scrollTo({ top: body.scrollHeight, behavior: 'instant' })
        if (!inputTaken) setInput(current => current === draftInput ? '' : current)
        setAttachments(current => current.filter(item => !attachments.includes(item)))
        inputRef.current?.focus()
        void refreshRef.current().catch(e => { if (mounted.current && appliedPrefill.current === sendingView) setError(errText(e)) })
      }
    } catch (e) {
      if (miniDraft) console.info(`[미니] 새 대화 보내기 오류 ${Math.round(performance.now() - miniStarted)}ms`, e)
      console.warn('[대화] 보내기 실패', errText(e))
      if (isSendingView()) {
        if (!accepted && inputTaken) restoreSubmittedInput(input)
        setPendingSend(null); setError(errText(e)); inputRef.current?.focus()
      } else if (composerBuffer && !pending && !accepted && inputTaken) restoreSubmittedInput(input)
    } finally {
      miniDraft?.onDraftSending(false)
      onDraftSending?.(false)
      if (isSendingView()) setSending(false)
      switchingSend.current = false
      sendInFlight.current = false
    }
    return accepted
  }
  const completed = workerView && !!conversation?.archived
  const canType = !!(snapshot?.account || draft) && !transitionLocked && !snapshot?.switching && !completed
  const scheduleStart = mini?.room?.scheduleStart
  useEffect(() => {
    if (!scheduleStart || !canType || sendInFlight.current || leadUsagePrompt || mini?.room?.replaceComposer) return
    if (draftInput !== scheduleStart.text) { setInput(scheduleStart.text); return }
    scheduleStart.consume()
    void send()
  }, [scheduleStart, draftInput, canType, leadUsagePrompt, mini?.room?.replaceComposer])
  useEffect(() => {
    if (transition) {
      transitionFocus.current = conversationViewKey
    } else if (!transitionLocked && canType && transitionFocus.current !== null) {
      const refocus = transitionFocus.current === conversationViewKey
      transitionFocus.current = null
      if (refocus && inputRef.current?.getClientRects().length) inputRef.current.focus({ preventScroll: true })
    }
  })
  const canQueueCodex = !!(conversationId && snapshot?.account?.provider === 'codex' && snapshot.active && !snapshot.switching)
  // 대화 추천: Claude·Codex 같게 입력이 비면 보이고, 보낼 때·새 턴이 시작될 때만 지운다
  const suggestion = canType && !active && !input ? snapshot?.suggestion : undefined
  // 보낸 뒤 입력창이 다시 쓸 수 있게 되면 커서를 되돌린다(새 대화가 만들어져 화면이 새로 그려진 경우 포함)
  useEffect(() => {
    if (!canType || !refocusInput) return
    refocusInput = false
    inputRef.current?.focus()
  }, [canType])
  useEffect(() => {
    let alive = true
    const id = prestart?.id
    if (!id) return
    const refresh = () => { void api.invoke('draft.settings', id).then(value => { if (alive) setDraftSettings(value) }).catch(e => alive && setError(errText(e))) }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { alive = false; window.removeEventListener('focus', refresh) }
  }, [prestart?.id, prestart?.state])
  const changeDraftSetting = (key: 'model' | 'effort', value: string) => {
    if (prestart?.id) void api.invoke('draft.settings', prestart.id, key, value).then(setDraftSettings).catch(e => setError(errText(e)))
  }
  const changeModel = (model: string) => {
    if (!conversationId || model === snapshot?.model) return
    setError('')
    void api.invoke('chat.setModel', conversationId, model).then(async () => { setEffort(await api.invoke('chat.effort', conversationId)); await refreshRef.current(true) }).catch(e => setError(errText(e)))
  }
  const switchLead = async () => {
    if (!conversationId || !switchTo || transitionLocked) return
    setError('')
    try { await api.invoke('chat.switchLead', conversationId, switchTo.provider, switchTo.model, switchTo.account?.accountId); setSwitchTo(null); await refreshRef.current(true) }
    catch (e) { setError(errText(e)) }
  }
  const changeEffort = (next: string) => {
    if (!conversationId || next === effort) return
    const before = effort; setError('')
    void api.invoke('chat.setEffort', conversationId, next).then(() => refreshRef.current(true)).catch(e => { setEffort(before); setError(errText(e)) })
  }
  const name = leadProvider === 'claude' ? 'Claude' : 'Codex'
  const onViewWorker = useCallback((taskId: string) => {
    closeSubagent()
    void changeWorkerTab({ type: 'open', taskId })
  }, [changeWorkerTab, closeSubagent])
  const onReplyError = useCallback((error: unknown) => setError(errText(error)), [])
  const suggestInComposer = useCallback((message: string) => {
    if (transitionLocked) return
    recalledPrompt.current = null
    setInput(current => current.includes(message) ? current : current.trim() ? `${current}\n${message}` : message)
    inputRef.current?.focus()
  }, [transitionLocked])
  const proposeAddon = useCallback((message: Message) => {
    setMaking(message.id)
    setInput(old => old || t('chat:addonRequest'))
    inputRef.current?.focus()
  }, [setMaking, setInput])
  const makeAddon = useCallback((example: string) => {
    setMaking('')
    if (example) setInput(old => old ? old + '\n' + example : example)
  }, [setMaking, setInput])
  useEffect(() => {
    const field = inputRef.current
    const make = (event: Event) => makeAddon((event as CustomEvent<string>).detail)
    field?.addEventListener('addon-create', make)
    return () => field?.removeEventListener('addon-create', make)
  }, [makeAddon, conversationId, draft])
  const runExternal = async (pending: ExternalSend, choice?: LeadUsageChoice) => {
    try {
      const sent = await send(false, choice, pending.text, pending)
      if (!pending.waiting) finishExternal(pending, sent)
    } catch (error) {
      if (pending === externalSend.current && pending.waiting) setLeadUsagePrompt(null)
      finishExternal(pending, false)
      setError(errText(error))
    }
  }
  const chooseLeadUsage = (action: LeadUsageChoice['action']) => {
    if (!leadUsagePrompt) return
    const choice = { action, notice: leadUsagePrompt.notice }
    const pending = externalSend.current
    if (pending?.waiting) void runExternal(pending, choice)
    else if (!pending) void send(false, choice, leadUsagePrompt.submitted?.text)
  }
  useImperativeHandle(sendText, () => (text: string) => {
    if (!chatRoot.current?.getClientRects().length) throw new Error(t('workspace:chatRequired'))
    if (making !== null || input.trim() || attachments.length || attaching) throw new Error(t('chat:clearDraft'))
    if (transitionLocked || sendInFlight.current || leadUsagePrompt || snapshot?.switching || changingPermission || (!conversationId && (!draft || draft.sending))) throw new Error(t('workspace:cannotSend'))
    if (externalSend.current) return Promise.resolve(false)
    return new Promise<boolean>(resolve => {
      const pending = { text, resolve, waiting: false }
      externalSend.current = pending
      void runExternal(pending)
    })
  })
  function addonInComposer(message: string, make = false) {
    if (make) return makeAddon(message)
    if (!inputRef.current || inputRef.current.disabled) throw new Error(t('chat:prepareConversation'))
    const current = inputRef.current.value.trim()
    if (current && current !== message.trim()) throw new Error(t('chat:clearDraft'))
    recalledPrompt.current = null
    setInput(message)
    setStylesOpen(false)
    setCommandMenuOpen(false)
    setPaletteClosedFor(message)
    inputRef.current.focus()
  }
  const transcript = useTranscript({ timeline, historyStart, requestId, startedAt, turnActive, leadProvider, sessionId, switching, conversationId,
    active, onOpen, onNew, onFile, setError, onReplyError, cards, finishedAnswerId, workerTasks, onViewWorker: workerView ? onViewWorker : undefined,
    onViewSubagent: conversationId ? setSubagentId : undefined, onAddon: conversationId ? proposeAddon : undefined })
  useShortcut('stopAi', target => {
    if (transitionLocked || !active || !conversationId || !chatRoot.current || target?.closest('.chat') !== chatRoot.current || escapeTaken()) return false
    void api.invoke('chat.cancel', conversationId).catch(e => setError(errText(e)))
  })
  const combinedTeam = workerView || !!mini?.room
  const leadStrip = <>
      {snapshot?.account ? <TeamStrip onMode={setTeamMode} combined={combinedTeam} conversationId={conversationId ?? undefined} lead={{ provider: snapshot.account.provider, model: snapshot.model, accountId: snapshot.account.id }} disabled={transitionLocked || active || snapshot.active || snapshot.switching || completed}
        refreshKey={`${snapshot.account.id}-${snapshot.active}-${cards.length}`} onError={setError} onChangeLead={(provider, account) => {
          if (selectedWorker) void changeWorkerTab({ type: 'lead' })
          setSwitchTo({ provider, model: 'default', account })
        }} />
        : !conversation && draft ? <TeamStrip combined={combinedTeam} lead={{ provider: draft.provider, model: draftSettings.model, accountId: draft.accountId }} disabled={!!active} refreshKey={draftKey} onError={setError} onChangeLead={draft.onLead} />
        : null}
      {conversation && snapshot && !snapshot.account && <span className="chat-lead">
        <span className="badge warn">{t('chat:deletedLead')}</span>
        <button className="ghost small" disabled={transitionLocked || snapshot.switching} onClick={() => { if (selectedWorker) void changeWorkerTab({ type: 'lead' }); setSwitchTo({ provider: 'claude', model: 'default' }) }}>{t('chat:chooseNewLead')}</button>
      </span>}
    </>
  // 제목은 목록과 같은 곳(프로젝트 대화 목록)에서 읽어 함께 바뀐다. 목록에 아직 없는 새 대화만 받은 값을 쓴다
  const title = listedTitle ?? conversation?.title
  const chatHeader = mini?.room ? <MessengerRoomHead title={title ?? mini.room.title ?? t('ai:newChat')} backDisabled={mini.room.backDisabled} onBack={mini.room.onBack} onComplete={mini.room.onComplete} onReopen={mini.room.onReopen} onNewWindow={mini.room.onNewWindow} lead={leadStrip} />
    : <div className="chat-head">
      <span className="chat-title" title={title}>{title ?? t('ai:chat')}</span>
      {leadStrip}
      {mini?.onFold && <button className="ghost small mini-fold" disabled={sending || !!snapshot?.switching} onClick={mini.onFold}>{t('common:collapse')}</button>}
    </div>
  const ComposerLayout = mini ? 'div' : Fragment
  return <>
    {(workerView || selectedSubagent) && <WorkerTabs view={workerTabs} subagent={selectedSubagent} onCloseSubagent={closeSubagent}
      leadProvider={leadProvider ?? conversation?.provider ?? draft?.provider} onChange={action => {
        if (action.type === 'lead' || action.type === 'open') closeSubagent()
        void changeWorkerTab(action)
      }}>
      {workerView && <div className="worker-view-team" hidden={!!transition}>{leadStrip}</div>}
      {transition && <LeadTransitionLabel transition={transition} />}
      {headerActions}
    </WorkerTabs>}
    {selectedSubagent && conversationId && <SubagentWorkTranscript key={JSON.stringify([conversationId, selectedSubagent.id])}
      conversationId={conversationId} task={selectedSubagent} onFile={onFile} TranscriptBody={WorkerHistoryBody}
      onBack={() => { closeSubagent(); if (!selectedSubagent.workerTaskId) void changeWorkerTab({ type: 'lead' }) }} />}
    {selectedWorker && conversationId && <div hidden={!!selectedSubagent} style={selectedSubagent ? undefined : { display: 'contents' }}>
    <WorkerTranscript key={selectedWorker.id} conversationId={conversationId} task={selectedWorker}
      onFile={onFile} TranscriptBody={WorkerHistoryBody} onSubagents={setWorkerSubagents} onViewSubagent={setSubagentId}
      leadResult={messages?.findLast(message => message.taskId === selectedWorker.id && (message.kind === 'task_result' || message.kind === 'task_question'))}
      onShowDispatch={() => { setJumpTaskId(selectedWorker.id); void changeWorkerTab({ type: 'lead' }) }} /></div>}
    <aside hidden={!!selectedWorker || !!selectedSubagent} ref={chatRoot} className="chat" role={workerView ? 'tabpanel' : undefined} aria-label={workerView ? t('chat:leadConversation') : undefined} style={dockWidth ? { ['--dock-w' as string]: `${dockWidth}px` } : undefined} onDragEnter={e => {
    if (!e.dataTransfer.types.some(t => t === 'Files' || t === 'application/x-hanul-file')) return
    e.preventDefault(); dragDepth.current++; setDragging(true)
  }} onDragOver={e => { if (dragging || e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes('application/x-hanul-file')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }} onDragLeave={e => {
    e.preventDefault(); if (--dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false) }
  }} onDrop={e => {
    e.preventDefault(); dragDepth.current = 0; setDragging(false)
    const internal = e.dataTransfer.getData('application/x-hanul-file')
    const files = Array.from(e.dataTransfer.files)
    if (!internal) return attachLocalFiles(files)
    attach(() => loadExplorerAttachment(JSON.parse(internal)))
  }}>
    {dragging && <div className="chat-drop-overlay">{t('chat:dropToAttach')}</div>}
    {(!mini || mini.replyOpen) && <>
    {!workerView && chatHeader}
    <div className="chat-body" ref={chatBody} aria-live="polite" {...scrollHandlers}>
      {mini?.room?.intro}
      {!conversation && !mini?.room?.notificationRoom && (empty ?? <div className="chat-empty"><p>{t('chat:startConversation')}</p><p className="muted">{t('chat:startConversationHint')}</p></div>)}
      {!sending && !conversation && mini?.room?.remaining}
      {!conversation && draft && prestart && !sending && (!mini || prestart.state !== 'ready') && <div className={`connecting ${prestart.state}`} role="status" title={prestart.message}>
        {prestart.state === 'starting' ? <><span className="dots"><i /><i /><i /></span><span className="muted">{t('chat:connecting', { provider: providerLabel(draft.provider) })}</span></>
          : prestart.state === 'ready' ? <><span className="ready-dot" aria-hidden="true" /><span className="muted">{t('chat:ready')}</span></>
          : <span className="muted">{t('chat:prestartFailed')}</span>}
      </div>}
      {conversation && !snapshot && !awaitingDraftSnapshot && showLoading && <div className="chat-empty" role="status"><p className="muted">{t('chat:loadingConversation')}</p></div>}
      {olderButton}
      <div ref={chatContent} className="chat-content">
        {transcript}
        {mini?.room?.afterMessages}
        {leadResponding && !['lead', 'activity'].includes(snapshot?.messages.at(-1)?.role ?? '') &&
          (name === 'Claude' ? snapshot?.progress && <div className="thinking" role="status">{snapshot.progress}</div> :
            <ThinkingStatus thinking={snapshot?.thinking} progress={snapshot?.progress} />)}
        {error && <p role="alert" className="error-text">{error}</p>}
        {loginNeeded && snapshot?.account && <button onClick={() => {
          setError(snapshot.account!.provider === 'codex' ? t('chat:finishInBrowser') : t('chat:finishInWindow'))
          void api.invoke('accounts.login', snapshot.account!.id).then(status => {
            if (status === 'ok') { setLoginNeeded(false); setError(t('chat:signedInResend')) }
            else setError(t('chat:stillSignedOut'))
          }).catch(e => setError(errText(e)))
        }}>{t('chat:signInAgain')}</button>}
      </div>
    </div>
    {latestButton}
    {transition && <LeadTransitionStatus transition={transition} />}
    {leadStatus && !leadStatus.checking && (!leadStatus.installed || leadStatus.login !== 'ok') && <p className="error-text" role="alert">{!leadStatus.installed ? t('chat:notInstalled') : t('chat:notSignedIn')}</p>}
    <ActiveChatProgress key={conversationId} conversationId={conversationId} cards={cards} leadActivity={leadActivity} leadStartedAt={leadActivity.lead || leadActivity.preparing ? snapshot?.startedAt : undefined} workers={workerTasks}
      onView={workerView ? onViewWorker : undefined} subagents={subagents} onViewSubagent={setSubagentId} />
    {conversationId && (snapshot?.followups || canQueueCodex) && <CodexFollowups
      snapshot={snapshot?.followups ?? { items: [], paused: false }} running={canQueueCodex} behavior={snapshot?.followUp} canResume={snapshot?.account?.provider === 'codex'}
      onCancel={takeBack} onSendNow={sendNow} sendingId={sendingId}
      onResume={() => void api.invoke('chat.resumeFollowups', conversationId).then(followups => {
        if (mounted.current) setSnapshot(s => s && { ...s, followups })
      }).catch(e => setError(errText(e)))} />}
    {visiblePendingSends.length > 0 && <div className="codex-followups">
      <ul className="codex-followups-list" aria-label={t('chat:pendingMessages')}>
        {visiblePendingSends.map((text, index) => {
          const queued = snapshot?.queuedInputs?.find(item => item.index === index)
          const label = claudeSendNowLabel(snapshot?.queuedInputs?.length ?? 0, !!queued && queued === snapshot?.queuedInputs?.at(-1), snapshot?.sendNow)
          const status = queued ? t('chat:queued') : preparingInput ? t('chat:preparing') : leadActivity.lead ? t('chat:waiting') : t('chat:sending')
          return <PendingSend key={queued?.id ?? index} text={splitScheduleReply(text).text} status={status}
            reason={queued ? undefined : snapshot?.pendingSendReason} images={queued?.images}
            busy={snapshot?.sendNow === 'sending' || !!sendingId}
            sendNow={queued && label ? { label, disabled: snapshot?.sendNow === 'blocked', run: () => void sendNow(queued.id) } : undefined}
            onAction={queued ? edit => void takeBack(queued.id, edit) : undefined} />
        })}
      </ul>
    </div>}
    {sendNowMessage && <div role="status" className="codex-followups">{sendNowMessage}</div>}
    </>}
      {mcpOpen && <div className="modal-backdrop mcp-backdrop" onInput={mcpDismiss.backdrop.onInput} onMouseDown={mcpDismiss.backdrop.onMouseDown} onClick={mcpDismiss.backdrop.onClick}><aside className="mcp-dialog" tabIndex={-1} role="dialog" aria-modal="true" aria-label="MCP">
        <div className="panel-head"><h2>MCP</h2><button className="icon-btn" aria-label={t('common:close')} onClick={() => setMcpOpen(false)}>×</button></div>
        <div className="panel-body"><McpPanel projectId={commandProject ?? undefined} provider={commandProvider} accountId={snapshot?.account?.id} /></div>
      </aside></div>}
    {commandProvider === 'claude' && snapshot?.sessionId && <ClaudeMods sessionId={snapshot.sessionId} isWorking={snapshot.active} dock={wide ? dockEl : null} />}
    {pluginsOpen && <div className="modal-backdrop mcp-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setPluginsOpen(false) }}><aside className="mcp-dialog" role="dialog" aria-modal="true" aria-label={t('chat:plugins')} tabIndex={-1} onKeyDown={e => { if (e.key === 'Escape') setPluginsOpen(false) }}><div className="panel-head"><h2>{t('chat:plugins')}</h2><button className="icon-btn" aria-label={t('common:close')} onClick={() => setPluginsOpen(false)}>×</button></div><div className="panel-body"><PluginsPanel projectId={commandProject ?? undefined} accountId={snapshot?.account?.id} /></div></aside></div>}
    {prompt === 'lead' && leadUsageBanner && <LeadUsageBanner notice={leadUsageBanner.notice} onClose={() => setLeadUsageBanner(null)} onMute={() => {
      setLeadUsageBanner(null)
      void api.invoke('chat.muteLeadUsage', leadUsageBanner.id).catch(e => setError(errText(e)))
    }} />}
    <ComposerLayout {...(mini ? { className: 'mini-composer' } : {})}>
    {mini?.folded && <div className="mini-resume"><span>{t('ai:newChat')}</span><span aria-hidden="true"> · </span><button className="ghost small" disabled={!mini.onResume} onClick={mini.onResume}>{t('chat:continueAsking')}</button></div>}
    {mini && !mini.replyOpen && error && <p className="error-text" role="alert">{error}</p>}
    {mini?.noAccount && !mini.replyOpen && <p className="error-text" role="status">{t('chat:connectAccount')}</p>}
    {mini?.room?.aboveComposer?.(snapshot?.messages.filter(m => m.role === 'user').length ?? 0)}
    {mini?.room?.workHint}
    {mini?.room?.replaceComposer}
    {transitionLocked && <div id={transitionHintId} className="muted small" role="status">{t('chat:changingLead')}</div>}
    {completed && <p className="muted small" role="status">{t('chat:completed')}</p>}
    {prompt === 'team' && conversationId && teamMode?.limit && <TeamLimitPrompt key={`team-limit:${conversationId}`}
      conversationId={conversationId} limit={teamMode.limit} percent={teamMode.teammateStopPercent} />}
    {making === '' && <div className="addon-proposal addon-question">{t('workspace:addon_question')}</div>}
    {conversationId && <AddonConfirmations key={conversationId} conversationId={conversationId} />}
    <form className="composer" hidden={!!mini?.room?.replaceComposer || completed} onSubmit={e => { e.preventDefault(); if (commandMenuOpen) closeComposerPalette(); if (!completed) void send() }}>
      {making !== null && <button type="button" className="small addon-chip" onClick={() => setMaking(null)}>{making ? t('workspace:addon_answer') : t('workspace:addon_chip')} ×</button>}
      <input ref={filePicker} type="file" multiple hidden onChange={e => {
        attachLocalFiles(Array.from(e.currentTarget.files ?? []))
        e.currentTarget.value = ''
      }} />
      {resumeOpen && commandProject && <SessionPicker projectId={commandProject} onClose={() => { setResumeOpen(false); inputRef.current?.focus() }} onError={setError}
        onSelect={c => { console.info(`[대화] /resume 열기 ${c.id}`); onOpen?.(c) }} />}
      {paletteOpen && <CommandPalette currentStyle={stylesOpen ? claudeOptions.outputStyle ?? '' : undefined} items={matches} index={selectedIndex}
        loading={mention ? mentionLoading : !commands} mentions={!!mention} searchFailed={currentFiles?.failed} onPick={runPick} onHover={setPaletteIndex} />}
      {!!attachments.length && chips(attachments, transitionLocked ? undefined : index => setAttachments(current => current.filter((_, i) => i !== index)))}
      <textarea ref={inputRef} spellCheck={false} onPaste={e => {
        const images = Array.from(e.clipboardData.items).filter(item => item.type.startsWith('image/')).map(item => item.getAsFile()).filter((file): file is File => !!file)
        if (!images.length) return
        e.preventDefault()
        attach(async () => Promise.all(images.map(async file => {
          if (file.size > 5 * 1024 * 1024) throw new Error(t('chat:imageLimit'))
          const data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(file) })
          return api.invoke('attachments.paste', data)
        })))
      }} value={input} onFocus={e => setMentionCaret(e.currentTarget.selectionStart)} onSelect={e => setMentionCaret(e.currentTarget.selectionStart)}
        onChange={e => { recalledPrompt.current = null; setInput(e.target.value); setMentionCaret(e.currentTarget.selectionStart); setStylesOpen(false); setCommandMenuOpen(false); if (paletteClosedFor !== null && e.target.value !== paletteClosedFor) setPaletteClosedFor(null) }}
        role="combobox" aria-expanded={paletteOpen} aria-controls="command-palette-list" aria-autocomplete="list" aria-activedescendant={paletteOpen && matches[selectedIndex] ? `command-${selectedIndex}` : undefined} onKeyDown={e => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Enter' && !e.shiftKey && !attachments.length && opensPluginsSettings(input, commandProvider)) { e.preventDefault(); setInput(''); setPluginsOpen(true); return }
        if (suggestion && e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
          e.preventDefault()
          setInput(suggestion)
          return
        }
        if (paletteOpen) {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setPaletteIndex(moveIndex(selectedIndex < 0 && e.key === 'ArrowUp' ? 0 : selectedIndex, e.key === 'ArrowDown' ? 1 : -1, matches.length)); return }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeComposerPalette(); return }
          const picked = matches[selectedIndex]
          if (mention && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'Tab' || e.key === 'Enter')) {
            if (picked || mentionLoading || currentFiles?.failed || e.key === 'Tab') {
              e.preventDefault()
              if (picked && !e.repeat) runPick(picked, e.key === 'Tab' ? 'insert' : 'select')
              return
            }
          }
          const action = composerCommandKey(e.nativeEvent, commandProvider, slashPalette, query ?? '', !!picked, !!matches[0])
          if (action) {
            e.preventDefault()
            if (action === 'insert') runPick(picked ?? matches[0], action)
            if (action === 'select') runPick(picked, action)
            return
          }
        }
        if (canQueueCodex && invertFollowUpKey(e) && (input.trim() || attachments.length)) {
          e.preventDefault()
          if (!e.repeat) void send(true)
          return
        }
        if (!paletteOpen && !leadUsagePrompt && !attachments.length && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          const restored = recallPrompt(e.nativeEvent, input, recalledPrompt.current, messages ?? [])
          if (restored !== undefined) {
            e.preventDefault()
            recalledPrompt.current = restored
            const text = restored?.text ?? ''
            setInput(text)
            setMentionCaret(text.length)
            setPaletteClosedFor(text)
            return
          }
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          if (!e.repeat && (input.trim() || attachments.length) && (snapshot?.account || draft) && !snapshot?.switching) void send()
        }
      }} disabled={!canType} aria-describedby={transitionLocked ? transitionHintId : undefined} placeholder={transitionLocked ? t('chat:changingLead') : suggestion ?? (snapshot?.account || draft ? t('chat:messagePlaceholder') : t('chat:choosePlaceholder'))}
        title={suggestion ? t('chat:acceptSuggestion') : undefined} />
      {codexRemoteOpen && rcOffered && commandProvider === 'codex' && <div className="rc-menu" role="dialog" aria-label="Remote Control">
        <p>Applies to local sessions; cloud sessions are unaffected.</p>
        {rcState.status === 'error' && rcState.error && <p role="alert" className="error-text">{rcState.error}</p>}
        {snapshot?.remoteControlAvailable !== false && <>
          <button onClick={() => { if (conversationId) void api.invoke('chat.remoteControl', conversationId).catch(e => setError(errText(e))) }}>{rcState.status === 'disconnected' ? 'Enable' : 'Disable'}</button>
          <button onClick={() => { if (conversationId) void api.invoke('chat.remoteControl', conversationId, 'pair').catch(e => setError(errText(e))) }}>Add device</button>
        </>}
        <button onClick={() => setCodexRemoteOpen(false)} aria-label={t('common:close')}>×</button>
        {rcState.pairing && <p>Enter this pairing code on your other device: <strong>{rcState.pairing.code}</strong><br />{formatDate(rcState.pairing.expiresAt * 1000, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })}{rcState.pairing.claimed ? ' ✓' : ''}</p>}
      </div>}
      <ComposerBar provider={commandProvider}
        canEdit={canType}
        onAttach={() => filePicker.current?.click()}
        onOpenAdd={closeComposerPalette}
        onMention={commandProvider === 'claude' && commandProject ? startFileMention : undefined}
        commandMenuOpen={paletteOpen && slashPalette}
        onToggleCommands={toggleCommandMenu}
        onDisableIdeContext={ideContextAvailable && ideContextOn ? () => setIdeContext(false) : undefined}
        usage={snapshot?.account && (snapshot.context && <ContextIndicator provider={snapshot.account.provider} context={snapshot.context} />)}
        settings={snapshot?.account
          ? { provider: snapshot.account.provider, model: snapshot.model, effort, disabled: transitionLocked || snapshot.switching, onModel: changeModel, onEffort: changeEffort }
          : !conversation && draft && {
            provider: draft.provider, ...draftSettings, disabled: !!active || prestart?.state !== 'ready',
            onModel: value => changeDraftSetting('model', value), onEffort: value => changeDraftSetting('effort', value),
          }}
        deferredSettings={snapshot?.active && !snapshot.switching}
        remote={commandProvider === 'codex' && rcOffered && rcState.status !== 'disconnected'
          ? <button type="button" className={rcState.status === 'error' ? 'rc-pill' : 'rc-pill on'} onClick={() => setCodexRemoteOpen(true)} title={rcState.serverName} aria-label="Remote Control"><RemoteIcon /><span>Remote Control</span></button>
          : commandProvider === 'claude' && rcState.status !== 'disconnected' && (rcState.status === 'connected'
          ? <a className="rc-pill on link" aria-label="Remote Control" title="Remote Control is active · Click to open claude.ai/code · Run /remote-control to turn off" href={rcState.sessionUrl} onClick={e => { e.preventDefault(); if (rcState.sessionUrl) void api.invoke('links.openWeb', rcState.sessionUrl) }}><RemoteIcon /><span>Remote Control</span></a>
          : <span className={rcState.status === 'connecting' ? 'rc-pill on' : 'rc-pill'} role="status" title={rcState.status === 'connecting' ? 'Connecting to claude.ai/code…' : `Remote Control error: ${rcState.error} · Run /remote-control to dismiss`} aria-label={rcState.status === 'connecting' ? 'Connecting to claude.ai/code…' : `Remote Control error: ${rcState.error} · Run /remote-control to dismiss`}><RemoteIcon /><span>Remote Control</span></span>)}
        permission={conversationId && <ChatPermissionPicker state={permissionMode} disabled={!!active || changingPermission || snapshot?.switching}
          onChange={mode => {
            setChangingPermission(true)
            void api.invoke('chat.setPermissionMode', conversationId, mode)
              .then(setPermissionMode)
              .catch(async e => {
                setError(errText(e))
                setPermissionMode(await api.invoke('chat.permissionMode', conversationId).catch(() => undefined))
              })
              .finally(() => setChangingPermission(false))
          }} />}
        active={!!active && !transitionLocked}
        actionDisabled={transitionLocked || (active ? !!snapshot?.switching : !(snapshot?.account || draft) || !!draft?.sending || attaching || changingPermission || (!input.trim() && !attachments.length))}
        onStop={() => { if (conversationId) void api.invoke('chat.cancel', conversationId).catch(e => setError(errText(e))) }} />
    </form>
    {mini && !mini.noTools && <MiniSchedule panel={mini.toolPanel} onPanel={mini.onToolPanel} onSuggest={suggestInComposer}
      onAddonInput={addonInComposer} provider={commandProvider} projectId={mini.projectId} accountId={snapshot?.account?.id} />}
    </ComposerLayout>
    {prompt === 'lead' && leadUsagePrompt && <LeadUsagePrompt notice={leadUsagePrompt.notice}
      onChoice={chooseLeadUsage}
      onClose={() => {
        closeLeadUsage(); requestAnimationFrame(() => inputRef.current?.focus())
      }} />}
    {switchTo && snapshot && !transitionLocked && <div className="modal-backdrop"><div className="modal" role="dialog" aria-modal="true" aria-labelledby="switch-lead-title">
      <h3 id="switch-lead-title">{t('ai:changeLead')}</h3>
      {snapshot.account ? <p>{t('chat:newLeadContext', { name })}</p>
        : <p>{t('chat:leadDeleted')}</p>}
      {snapshot.active && <p role="alert">{t('ai:waitReply')}
        <button className="small" onClick={() => { if (conversationId) void api.invoke('chat.cancel', conversationId).catch(e => setError(errText(e))) }}>{t('chat:stop')}</button></p>}
      {switchTo.account ? <p className="provider-mark" data-provider={switchTo.provider}>{t('chat:newLead')} · {switchTo.account.name}</p> : <label className="provider-choice">{t('chat:newLead')} <select value={switchTo.provider} onChange={e => setSwitchTo({ provider: e.target.value as Provider, model: 'default' })}>
        {(['claude', 'codex'] as const).filter(p => !snapshot.account || p !== snapshot.account.provider).map(p => <option key={p} value={p}>{p === 'claude' ? 'Claude' : 'Codex'}</option>)}
      </select></label>}
      <div className="dialog-actions"><button onClick={() => setSwitchTo(null)}>{t('common:cancel')}</button>
        <button className="primary" disabled={transitionLocked || snapshot.active} onClick={() => void switchLead()}>{t('chat:change')}</button></div>
    </div></div>}
    {wide && commandProvider === 'claude' && <div className="claude-mod-dock" ref={setDockEl}><div className="claude-mod-dock-handle" role="separator" aria-orientation="vertical" aria-label={t('chat:dockWidth')} onPointerDown={e => {
      const root = chatRoot.current
      if (!root) return
      e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId)
      const move = (ev: PointerEvent) => { const r = root.getBoundingClientRect(); setDockWidth(Math.round(Math.min(r.width * .7, Math.max(200, r.right - ev.clientX)))) }
      const up = (ev: PointerEvent) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); const r = root.getBoundingClientRect(); try { localStorage.setItem('hanul.modDockWidth', String(Math.round(Math.min(r.width * .7, Math.max(200, r.right - ev.clientX))))) } catch { /* 저장 못 해도 이번 화면에는 적용됨 */ } }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up)
    }} /></div>}
    </aside>
    <div ref={bindQuestionSlot} className="question-slot" />
  </>
}

function useStableWorkerTasks(tasks: WorkerViewTask[] | undefined) {
  const previous = useRef(tasks)
  // Tab selection returns a fresh IPC array even when the task list is unchanged.
  const stable = useMemo(() => {
    const before = previous.current
    return before === tasks || JSON.stringify(before) === JSON.stringify(tasks) ? before : tasks
  }, [tasks])
  useLayoutEffect(() => { previous.current = stable }, [stable])
  return stable
}

function sameTranscriptMessages(previous: Message[] | null | undefined, next: Message[] | null | undefined) {
  if (previous === next) return true
  if (!previous || !next || previous.length !== next.length) return false
  // Check the rows most likely to change first. Live updates share the older row objects.
  for (let index = next.length - 1; index >= 0; index--) {
    const before = previous[index]
    const after = next[index]
    if (before !== after && (before.id !== after.id || before.text !== after.text || !sameTranscriptValue(before, after))) return false
  }
  return true
}

function sameTranscriptValue(before: unknown, after: unknown): boolean {
  if (before === after) return true
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return false
  if (Array.isArray(before)) {
    return Array.isArray(after) && before.length === after.length &&
      before.every((value, index) => sameTranscriptValue(value, after[index]))
  }
  if (Array.isArray(after)) return false
  const left = before as Record<string, unknown>
  const right = after as Record<string, unknown>
  const keys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return keys.every(key => left[key] === undefined || (Object.hasOwn(right, key) && sameTranscriptValue(left[key], right[key]))) &&
    rightKeys.every(key => right[key] === undefined || Object.hasOwn(left, key))
}

const TRANSCRIPT_PAGE_SIZE = 200
const OLDER_MESSAGES_THRESHOLD = 160

function resizeScrollBehavior({ followsLatest, codexJumping, prepending, gliding }: {
  followsLatest: boolean; codexJumping: boolean; prepending: boolean; gliding: boolean
}) {
  if (!followsLatest || codexJumping || prepending) return null
  return gliding ? 'smooth' : 'instant'
}

function useTranscriptScroll(
  conversationId: string | undefined, messages: Message[] | null | undefined, cards: ProgressCard[] | undefined,
  provider: Provider | undefined, visible: boolean, turnActive?: boolean, thinking?: string, progress?: string, extra?: unknown,
  jumpIndex?: number
) {
  const chatBody = useRef<HTMLDivElement>(null)
  const chatContent = useRef<HTMLDivElement>(null)
  const followsLatest = useRef(true)
  const [hasNewContent, setHasNewContent] = useState(false)
  const claudeSentAt = useRef(0)
  const claudeGlide = useRef<ReturnType<typeof claudeScrollToBottom>>(null)
  const codexJumping = useRef(false)
  const lastTop = useRef(0)
  const [historyAnchor, setHistoryAnchor] = useState<{ conversationId?: string; id: string; index: number } | null>(null)
  const latestStart = Math.max(0, (messages?.length ?? 0) - TRANSCRIPT_PAGE_SIZE)
  const anchoredIndex = useMemo(() => {
    if (!historyAnchor || historyAnchor.conversationId !== conversationId || !messages) return -1
    if (messages[historyAnchor.index]?.id === historyAnchor.id) return historyAnchor.index
    return messages.findIndex(message => message.id === historyAnchor.id)
  }, [historyAnchor, conversationId, messages])
  const historyStart = Math.min(latestStart, anchoredIndex < 0 ? latestStart : anchoredIndex,
    jumpIndex !== undefined && jumpIndex >= 0 ? jumpIndex : latestStart)
  const prepend = useRef<{
    conversationId?: string; start: number; height: number; top: number; anchor?: { row: Element; top: number }
  } | null>(null)
  function pinHistory(index: number) {
    const message = messages?.[index]
    if (message) setHistoryAnchor({ conversationId, id: message.id, index })
  }
  function loadOlder(body: HTMLDivElement) {
    if (!visible || historyStart === 0 || prepend.current) return
    const viewportTop = body.getBoundingClientRect().top
    let anchor: { row: Element; top: number } | undefined
    for (let row = (chatContent.current ?? body).firstElementChild; row; row = row.nextElementSibling) {
      const bounds = row.getBoundingClientRect()
      if (bounds.bottom <= viewportTop) continue
      anchor = { row, top: bounds.top }
      break
    }
    prepend.current = { conversationId, start: historyStart, height: body.scrollHeight, top: body.scrollTop, anchor }
    followsLatest.current = false
    claudeGlide.current = null
    claudeSentAt.current = 0
    pinHistory(Math.max(0, historyStart - TRANSCRIPT_PAGE_SIZE))
  }
  // 따라갈 기록이 있을 때만 최신 위치에 붙는다. 알림 카드·남은 일만 있는 화면은 위에서부터 보인다
  const hasTranscript = !!conversationId || !!messages?.length
  useLayoutEffect(() => {
    followsLatest.current = hasTranscript
    setHasNewContent(false)
    claudeSentAt.current = 0
    claudeGlide.current = null
    codexJumping.current = false
    lastTop.current = 0
    prepend.current = null
    setHistoryAnchor(null)
  }, [conversationId, hasTranscript])
  useLayoutEffect(() => {
    if (visible && jumpIndex !== undefined && jumpIndex >= 0 && anchoredIndex !== historyStart) pinHistory(historyStart)
  }, [visible, jumpIndex, anchoredIndex, historyStart])
  useLayoutEffect(() => {
    const before = prepend.current
    const body = chatBody.current
    if (!before) return
    prepend.current = null
    if (!body || !visible || before.conversationId !== conversationId || historyStart >= before.start) return
    const anchor = before.anchor
    const top = anchor && body.contains(anchor.row)
      ? body.scrollTop + anchor.row.getBoundingClientRect().top - anchor.top
      : before.top + body.scrollHeight - before.height
    body.scrollTo({ top, behavior: 'instant' })
    lastTop.current = body.scrollTop
  }, [historyAnchor, historyStart, visible, conversationId])
  // 진단: 대화를 연 뒤·답이 끝난 뒤 40초 동안과 답을 받는 동안 0.1초마다 높이·위치가 바뀔 때만 남긴다
  // (새로 열 때 맨 아래로 안 가는 문제, 답이 나올 때 내려갔다 올라갔다 하는 문제 확인용)
  useEffect(() => {
    if (!conversationId) return
    const started = Date.now()
    let last = ''
    const timer = setInterval(() => {
      const body = chatBody.current
      if (!turnActive && Date.now() - started > 40000) { clearInterval(timer); return }
      if (!body) return
      const now = `sh=${body.scrollHeight} ch=${body.clientHeight} st=${Math.round(body.scrollTop)}`
      if (now === last) return
      last = now
      const mods = document.querySelectorAll('.claude-mod-drawing').length
      console.info(`[진단] scroll watch ${conversationId} +${Date.now() - started}ms gap=${Math.round(body.scrollHeight - body.clientHeight - body.scrollTop)} ${now} follows=${followsLatest.current} glide=${!!claudeGlide.current} mods=${mods}`)
    }, 100)
    return () => clearInterval(timer)
  }, [conversationId, turnActive])
  useLayoutEffect(() => {
    const body = chatBody.current
    if (!body || !visible) return
    const content = chatContent.current
    let height = body.clientHeight
    const observer = new ResizeObserver(entries => {
      const nextHeight = body.clientHeight
      const viewportChanged = nextHeight !== height
      height = nextHeight
      if (!height || (!viewportChanged && !(content && entries.some(entry => entry.target === content)))) return
      const behavior = resizeScrollBehavior({
        followsLatest: followsLatest.current, codexJumping: codexJumping.current,
        prepending: !!prepend.current, gliding: !!claudeGlide.current
      })
      if (!behavior) return
      const top = body.scrollHeight
      const gap = top - height - body.scrollTop
      if (gap <= 1) return
      body.scrollTo({ top, behavior })
      if (behavior === 'instant') lastTop.current = body.scrollTop
      if (viewportChanged) {
        console.info(`[진단] scroll resize-${behavior === 'smooth' ? 'glide' : 'fix'} ${conversationId} gap=${Math.round(gap)} ch=${height}`)
      } else {
        console.info(`[진단] scroll content-fix gap=${Math.round(gap)} sh=${top}`)
      }
    })
    observer.observe(body)
    if (content) observer.observe(content)
    return () => observer.disconnect()
  }, [visible, conversationId])
  const lastVisibleMessage = messages?.findLast(message => message.role !== 'worker')
  const lastMessageId = lastVisibleMessage?.id
  const lastMessageText = lastVisibleMessage?.text
  const content = { conversationId, visible, messages, lastMessageId, lastMessageText, cards, turnActive, provider, thinking, progress, extra }
  const previousContent = useRef<typeof content | null>(null)
  useLayoutEffect(() => {
    const body = chatBody.current
    if (!body || !visible) {
      if (previousContent.current) previousContent.current.visible = false
      claudeGlide.current = null
      return
    }
    const previous = previousContent.current
    previousContent.current = content
    if (previous && previous.conversationId === conversationId && previous.visible === visible &&
      previous.cards === cards && previous.turnActive === turnActive && previous.provider === provider &&
      previous.thinking === thinking && previous.progress === progress && previous.extra === extra &&
      sameTranscriptMessages(previous.messages, messages)) return
    if (followsLatest.current) {
      const glide = claudeGlide.current
      if (glide) {
        // 진단: 부드러운 이동이 끝나지 않아 따라가기를 건너뛰는지(가만히 있어도 따라가다 멈추는 현상 확인용)
        if (Date.now() - glide.startedAt > CLAUDE_GLIDE_MS && !glide.reported) {
          glide.reported = true
          console.info(`[진단] scroll glide-stuck ${conversationId} ${Date.now() - glide.startedAt}ms gap=${Math.round(body.scrollHeight - body.clientHeight - body.scrollTop)}`)
        }
        return
      }
      if (Date.now() - claudeSentAt.current < CLAUDE_GLIDE_MS) {
        claudeGlide.current = claudeScrollToBottom(body, true)
      } else body.scrollTo({ top: body.scrollHeight, behavior: 'instant' })
      lastTop.current = body.scrollTop
      if (!previous || previous.conversationId !== conversationId || !previous.visible) console.info(`[진단] scroll bottom ${conversationId} messages=${messages?.length ?? 'none'} sh=${body.scrollHeight} ch=${body.clientHeight} st=${Math.round(body.scrollTop)}`)
    } else if (previous && (previous.lastMessageId !== lastMessageId || previous.lastMessageText !== lastMessageText ||
      previous.cards !== cards || previous.extra !== extra)) {
      setHasNewContent(true)
    }
  }, [conversationId, messages, lastMessageId, lastMessageText, cards, turnActive, provider, thinking, progress, extra, visible])
  // 진단: 따라가기가 바뀔 때 직전 사용자 입력(휠·키·끌기)이 있었는지 같이 남긴다(사용자 스크롤인지 화면 변화인지 가르려고)
  const lastInput = useRef<{ kind: string; at: number } | null>(null)
  const inputNote = () => lastInput.current ? `input=${lastInput.current.kind} ${Date.now() - lastInput.current.at}ms ago` : 'input=none'
  const scrollHandlers = {
    onWheel: (event: React.WheelEvent<HTMLDivElement>) => {
      lastInput.current = { kind: event.deltaY < 0 ? 'wheel-up' : 'wheel-down', at: Date.now() }
      if (event.deltaY < 0 && event.currentTarget.scrollTop === 0) loadOlder(event.currentTarget)
    },
    onPointerDown: () => { lastInput.current = { kind: 'pointer', at: Date.now() } },
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => { lastInput.current = { kind: `key-${event.key}`, at: Date.now() } },
    onScroll: (event: React.UIEvent<HTMLDivElement>) => {
      const body = event.currentTarget
      const glide = claudeGlide.current
      if (glide && body.scrollTop >= glide.scrollTop) { glide.scrollTop = body.scrollTop; return }
      claudeGlide.current = null
      if (!body.clientHeight) return
      // 따라가기 끄기는 사용자가 위로 올렸을 때만: 바닥에서 멀어졌어도(내용이 늘거나 칸 높이가 바뀜) 아래로 내리는 중이거나 사용자 입력이 없으면 끄지 않는다
      // (로그 근거: wheel-down 중 gap=205로 꺼져 "아래로 안 내려가는" 현상)
      const previousTop = lastTop.current
      lastTop.current = body.scrollTop
      const height = body.clientHeight
      const top = body.scrollHeight
      const gap = top - height - body.scrollTop
      const atBottom = gap <= 24
      const input = lastInput.current
      const recentInput = input && Date.now() - input.at < (input.kind === 'pointer' ? 10000 : 1000)
      const userUp = body.scrollTop < previousTop - 1 && recentInput && input.kind !== 'wheel-down'
      if (userUp && body.scrollTop <= OLDER_MESSAGES_THRESHOLD && historyStart > 0) loadOlder(body)
      const follows = !prepend.current && (atBottom || (followsLatest.current && !userUp))
      if (!prepend.current && !follows && followsLatest.current && anchoredIndex < 0) pinHistory(historyStart)
      if (anchoredIndex >= 0 && follows && atBottom && recentInput && input.kind !== 'wheel-up' && body.scrollTop > previousTop && !codexJumping.current) {
        setHistoryAnchor(null)
      }
      if (follows !== followsLatest.current) console.info(`[진단] scroll follows ${followsLatest.current}->${follows} ${conversationId} ${inputNote()} gap=${Math.round(gap)} sh=${top} ch=${height}`)
      followsLatest.current = follows
      if (!followsLatest.current) claudeSentAt.current = 0
      if (followsLatest.current) setHasNewContent(false)
    },
    onScrollEnd: (event: React.UIEvent<HTMLDivElement>) => {
      const glide = claudeGlide.current
      if (!glide) return
      claudeSentAt.current = 0
      const body = event.currentTarget
      const top = body.scrollHeight
      const gap = top - body.clientHeight - body.scrollTop
      claudeGlide.current = followsLatest.current
        ? claudeScrollToBottom(body, gap >= CLAUDE_GLIDE_GAP && Date.now() - glide.startedAt < CLAUDE_GLIDE_MS, top)
        : null
    }
  }
  const latestButton = hasNewContent && <button type="button" className="ghost small" onClick={() => {
      followsLatest.current = true
      setHasNewContent(false)
      const body = chatBody.current
      if (body && provider === 'codex') {
        codexJumping.current = true
        codexJumpToBottom(body, () => {
          codexJumping.current = false
          setHistoryAnchor(null)
        })
      } else if (body) {
        body.scrollTo({ top: body.scrollHeight, behavior: 'instant' })
        lastTop.current = body.scrollTop
        setHistoryAnchor(null)
      }
    }}>{t('chat:latest')}</button>
  const olderButton = historyStart > 0 && <button type="button" className="ghost small chat-older" onClick={() => {
    if (chatBody.current) loadOlder(chatBody.current)
  }}>{t('chat:showEarlier')}</button>
  return { chatBody, chatContent, followsLatest, setHasNewContent, claudeSentAt, claudeGlide, scrollHandlers, latestButton, historyStart, olderButton }
}

function WorkerHistoryBody({ conversationId, task, messages, onFile, onError, children, instructionId, contentVersion, subagentView, subagents, onViewSubagent }: WorkerHistoryBodyProps) {
  const running = task.status === 'running'
  const onReplyError = useCallback((error: unknown) => onError(errText(error)), [onError])
  const sentFileContext = useMemo(() => ({ conversationId, taskId: task.id }), [conversationId, task.id])
  const { chatBody, chatContent, scrollHandlers, latestButton, historyStart, olderButton } = useTranscriptScroll(task.id, messages, undefined, task.provider, true, running, undefined, undefined, contentVersion)
  const transcript = useTranscript({ timeline: messages, historyStart, turnActive: running, leadProvider: task.provider, requestId: messages?.findLast(message => message.role === 'user')?.id,
    onFile, setError: onError, onReplyError, readOnly: true, instructionId, expansionScope: task.id, sentFileContext: subagentView ? undefined : sentFileContext, subagents, onViewSubagent })
  return <>
    <div className="chat-body" ref={chatBody} aria-live="polite" {...scrollHandlers}>{olderButton}<div ref={chatContent} className="chat-content">{transcript}{children}</div></div>
    {latestButton}
  </>
}

interface TranscriptOptions {
  /** 펼침 상태를 나누는 단위(대화 또는 작업) */
  expansionScope?: string
  sentFileContext?: { conversationId: string; taskId: string }
  timeline?: Message[] | null
  historyStart: number
  requestId?: string
  startedAt?: number
  turnActive?: boolean
  leadProvider?: Provider
  sessionId?: string | null
  switching?: boolean
  conversationId?: string
  active?: boolean
  onOpen?: (conversation: Conversation) => void
  onNew?: () => void
  onFile: (path: string) => void
  setError: (message: string) => void
  onReplyError: (error: unknown) => void
  cards?: ProgressCard[]
  finishedAnswerId?: string | null
  workerTasks?: WorkerViewTask[]
  onViewWorker?: (id: string) => void
  onViewSubagent?: (messageId: string) => void
  subagents?: SubagentTask[]
  onAddon?: (message: Message) => void
  readOnly?: boolean
  instructionId?: string
}

function transcriptTimeline(messages: Message[] | null | undefined, workerTasks?: WorkerViewTask[]) {
  if (!messages || !workerTasks?.length) return messages
  const timeline = [...messages]
  const notices = new Set(timeline.filter(message => message.kind === 'task_dispatch').map(message => message.taskId))
  for (const task of workerTasks) {
    if (notices.has(task.id)) continue
    const position = timeline.findIndex(message => message.taskId === task.id || message.createdAt > task.startedAt)
    timeline.splice(position < 0 ? timeline.length : position, 0, {
      id: `dispatch:${task.id}`, kind: 'task_dispatch', taskId: task.id, taskTitle: task.title, text: t('ai:dispatched', { title: task.title }),
      role: 'system', accountId: null, provider: null, createdAt: task.startedAt
    })
  }
  return timeline
}

function renderActivity(message: Message, context: { conversationId: string; taskId?: string } | undefined, running: boolean, onError: (message: string) => void,
  scope: string, onFile: (path: string) => void, onReplyError: (error: unknown) => void, expansion: CodexExpansion, turn?: CodexTurn) {
  const activity = message.activity!
  const files = context && presentationFiles(message)
  if (files && context) return <SentFiles {...context} messageId={message.id} files={files} onError={onError} />
  if (message.provider === 'claude') return <ClaudeActivity group={{ claudeRows: [[{ id: message.id, activity, active: running, thinking: [] }]] }} scope={scope} onFile={onFile} onError={onReplyError} />
  if (activity.type !== 'mcpToolCall') return <CodexPlain activity={activity} />
  return codexEntries(message, turn).map(entry => <CodexItem key={entry.id} entry={entry} turn={turn} expansion={expansion} grouped={false} />)
}

function useTranscript({ timeline, historyStart, requestId, startedAt, turnActive, leadProvider, sessionId, switching, conversationId,
  active, onOpen, onNew, onFile, setError, onReplyError, cards, finishedAnswerId, workerTasks, onViewWorker, onViewSubagent, subagents, onAddon, readOnly, instructionId, sentFileContext, expansionScope }: TranscriptOptions) {
  const expansion = useCodexExpansion(expansionScope ?? conversationId)
  // Typing updates the composer without reprocessing the existing replies.
  const transcript = useMemo(() => {
    if (!timeline) return null
    const tasks = new Map(workerTasks?.map(task => [task.id, task]))
    const requestIndex = turnActive && requestId ? timeline.findIndex(message => message.id === requestId) : -1
    const startedIndex = turnActive && requestIndex < 0 && startedAt !== undefined
      ? timeline.findIndex(message => message.createdAt >= startedAt) : -1
    const activeFrom = requestIndex >= 0 ? requestIndex : startedIndex >= 0 ? startedIndex : timeline.length
    const activeMessageIds = new Set(timeline.slice(Math.max(activeFrom, historyStart)).map(message => message.id))
    const addonAnswers = onAddon && !readOnly ? addonAnswerIds(timeline, activeFrom) : undefined
    const who = (m: Message) => m.role === 'system' ? t('chat:notice') : `${m.provider === 'claude' ? 'Claude' : m.provider === 'codex' ? 'Codex' : ''}${m.role === 'lead' && !readOnly ? t('chat:leadSuffix') : ''}`
    const dispatchCard = (message: Message) => {
      const view = dispatchView(message, cards ?? [], timeline)
      const task = message.taskId ? tasks.get(message.taskId) : undefined
      const card: ProgressCard | undefined = task ? {
        id: task.id, taskId: task.id, title: task.title, who: delegatedTo(task.provider, task.accountName),
        status: task.status === 'cancelled' ? 'stopped' : task.status, startedAt: task.startedAt, endedAt: task.endedAt, step: '', subagents: [],
        workActivity: task.workActivity ?? view?.card?.workActivity
      } : view?.card
      if (!task && !view) return <div className="chat-lead-elapsed">{message.text}</div>
      return <DispatchCard title={message.taskTitle ?? message.text} card={card} result={view?.result}
        taskId={task?.id} provider={task?.provider} onView={task && onViewWorker ? () => onViewWorker(task.id) : undefined} />
    }
    const fileContext = sentFileContext ?? (conversationId ? { conversationId } : undefined)
    const visible = timeline.slice(historyStart)
    const groups = groupClaudeActivities(visible, Math.max(0, activeFrom - historyStart), !!onViewSubagent && !readOnly)
    const scope = expansionScope ?? conversationId ?? ''
    return codexRows(groups, codexTurns(timeline, !!turnActive), expansion.isTurnOpen).map(row => {
      if ('claudeRows' in row) return <ClaudeActivity key={row.claudeRows[0][0].id} group={row} scope={scope} onFile={onFile} onError={onReplyError} />
      if (row.kind === 'turn') return <CodexTurnHeader key={`turn:${row.turn.id}`} turn={row.turn} open={row.open} onToggle={() => expansion.toggleTurn(row.turn)} />
      if (row.kind === 'elapsed') return <CodexElapsed key={row.id} elapsedMs={row.elapsedMs} />
      if (row.kind === 'group') return <CodexGroup key={row.id} row={row} expansion={expansion} />
      if (row.kind === 'images') return <CodexImages key={row.id} count={row.messages.length}>
        {row.messages.map(message => {
          const files = fileContext && presentationFiles(message)
          return files && <SentFiles key={message.id} {...fileContext} messageId={message.id} files={files} onError={setError} />
        })}
      </CodexImages>
      const { message } = row
      if (message.id === instructionId) return <details className="worker-instruction" key={message.id}>
        <summary>{t('chat:assignedInstruction')}</summary><div className="plain">{message.text}</div>
        {!!message.attachments?.length && chips(message.attachments, undefined, fileContext && { ...fileContext, messageId: message.id })}
      </details>
      if (message.kind === 'lead_change') return <div className="chat-divider" role="separator" key={message.id}>{message.text}</div>
      const addon = message.role === 'user' ? splitAddon(message.text) : undefined
      const userReply = addon ? splitScheduleReply(addon.text) : undefined
      const provider = message.provider ?? leadProvider
      const canCopyResponse = message.role === 'lead' && provider && !activeMessageIds.has(message.id)
      // Claude's local command output keeps this ID in both the live stream and the saved transcript.
      const isClaudeCommandOutput = provider === 'claude' &&
        (message.id.endsWith(':local-command') || message.sourceIds?.some(id => id.endsWith(':local-command')))
      const responseCopyLabel = provider === 'claude' ? (isClaudeCommandOutput ? t('chat:copyMessage') : t('chat:copyReply')) : t('chat:copy')
      return <Fragment key={message.id}>
        {message.kind === 'task_dispatch' ? dispatchCard(message) : <>
        {message.activity?.type === 'thinking' && message.provider === 'claude'
          ? <ClaudeThinking activity={message.activity} running={activeMessageIds.has(message.id) && message.activity.status === 'inProgress'} onFile={onFile} onError={onReplyError} />
          : onViewSubagent && message.activity && (message.activity.taskId || message.provider === 'codex' && message.activity.agentThreadIds?.length)
            ? (subagents ?? subagentTasks([message])).filter(task => task.messageId === message.id).map(task =>
                <SubagentCard key={task.id} task={task} onView={() => onViewSubagent(task.id)} />)
          : message.activity ? renderActivity(message, fileContext, activeMessageIds.has(message.id), setError, scope, onFile, onReplyError, expansion, row.turn) : message.role === 'lead' && !message.text.trim() ? null : message.role === 'user' ? <article className="chat-message user">
            {conversationId && canRewind(message, leadProvider, !!active, sessionId) && <RewindMenu disabled={!!switching} conversationId={conversationId} message={message} onOpen={onOpen} onNew={onNew} onError={setError} />}
            <div className="chat-user-content">
              {addon?.label && <strong className="small addon-name"><SidebarIcon name="addons" />{addon.label}</strong>}
              {userReply?.alerts.length ? <blockquote className="schedule-reply-quote">{userReply.alerts.map((alert, index) => <div key={index}>{alert}</div>)}</blockquote> : null}
              <div className="bubble">{commandRecord(userReply?.text ?? addon?.text ?? message.text)}{!!message.attachments?.length &&
                chips(message.attachments, undefined, fileContext && { ...fileContext, messageId: message.id })}</div>
              {provider === 'codex' && message.text.trim() && <div className="chat-copy-actions codex">
                <CopyButton text={userReply?.text ?? addon?.text ?? message.text} label={t('chat:copyMessage')} copiedLabel={t('chat:copied')} feedbackMs={1500} className="chat-message-copy" />
              </div>}
            </div>
          </article>
          : <article className={`chat-message ai ${message.role}${message.id === finishedAnswerId ? ' answer-in' : ''}`}>
            <div className="msg-who provider-mark" data-provider={message.role === 'lead' ? provider : message.provider}>{who(message)}</div>
            {message.role === 'system' ? <div className="plain">{message.text}</div> : <MarkdownReply text={message.text} onFile={onFile} onError={onReplyError} copyCode={message.role === 'lead' ? provider : undefined} />}
            {message.files?.length && conversationId ? <ResultFiles conversationId={conversationId} files={message.files} onError={setError} onOpen={onFile} /> : null}
            {(canCopyResponse || addonAnswers?.has(message.id)) && <div className={`chat-copy-actions ${provider}`}>
              {canCopyResponse && <CopyButton text={message.text} label={responseCopyLabel} copiedLabel={provider === 'codex' ? t('chat:copied') : undefined} className="chat-message-copy" />}
              {onAddon && addonAnswers?.has(message.id) && <button type="button" className="small addon-save" title={t('chat:saveAddon')}
                aria-label={t('chat:saveAddon')} onClick={() => onAddon(message)}><SidebarIcon name="addons" /></button>}
            </div>}
          </article>}
        </>}
      </Fragment>
    })
  }, [timeline, historyStart, requestId, startedAt, turnActive, leadProvider, sessionId, switching, conversationId, active, onOpen, onNew, onFile, setError, onReplyError, cards, finishedAnswerId, workerTasks, onViewWorker, onViewSubagent, subagents, onAddon, readOnly, instructionId, sentFileContext, expansionScope, expansion])
  return transcript
}
