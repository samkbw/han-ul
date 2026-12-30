import { t } from '../shared/i18n'
import { randomUUID } from 'node:crypto'
import { CHAT_TABS_EVENT, sessionKey, type ChatSession, type ChatTab, type ChatTabAction, type ChatTabsState } from '../shared/chatTabs'
import { combineWorkActivity, workActivityLabel, type Conversation, type WorkActivity } from '../shared/ipc-types'
import { log, logOp, logOpSync } from './log'
import type { RoutedWindow, WindowRegistry } from './windowRegistry'

type SavedTab = { id: string; session: ChatSession | null; draftId?: string }
export type SavedChatTabs = { selectedTabId: string; tabs: SavedTab[] }
type Workspace<W> = { window: W; state: ChatTabsState; persist: boolean }
type Restoration = { projectId: string; result?: Promise<ChatTabsState | null> }
type Store = {
  read(projectId: string): SavedChatTabs | undefined
  write(projectId: string, state: SavedChatTabs): void
  find(projectId: string, session: ChatSession): Promise<Conversation | null>
  last(projectId: string): Promise<Conversation | null>
}

const newTab = (): ChatTab => ({ id: randomUUID(), conversation: null, active: false, unread: 0 })

export class ChatTabs<W extends RoutedWindow> {
  private readonly workspaces = new Map<number, Workspace<W>>()
  private readonly restoring = new Map<number, Restoration>()
  private readonly activity = new Map<string, Map<string, WorkActivity>>()
  private revision = 0

  constructor(private readonly registry: WindowRegistry<W>, private readonly store: Store,
    private readonly flash: (win: W, value: boolean) => void,
    private readonly layoutChanged: (win: W) => void = () => undefined) {}

  private owner(id: string): { workspace: Workspace<W>; tab: ChatTab } | undefined {
    for (const workspace of this.workspaces.values()) {
      if (workspace.window.isDestroyed()) continue
      const tab = workspace.state.tabs.find(tab => tab.conversation?.id === id)
      if (tab) return { workspace, tab }
    }
  }

  conversation(id: string): Conversation | undefined {
    for (const { state } of this.workspaces.values()) {
      const conversation = state.tabs.find(tab => tab.conversation?.id === id)?.conversation
      if (conversation) return conversation
    }
  }

  windowFor(id: string): W | undefined { return this.owner(id)?.workspace.window }
  hasUnread(win: W): boolean { return this.workspaces.get(win.id)?.state.tabs.some(tab => tab.unread > 0) ?? false }

  running(id: string): boolean | undefined {
    return this.conversation(id) ? this.activity.has(id) : undefined
  }

  runningForNotification(id: string): boolean | undefined {
    const conversation = this.conversation(id)
    if (!conversation) return undefined
    const jobs = this.activity.get(id)
    if (!jobs) return false
    const lead = jobs.get('lead')
    return conversation.provider !== 'codex' || jobs.size !== 1 || !lead?.background ||
      !!(lead.preparing || lead.lead || lead.worker || lead.subagents || lead.stopping || lead.stopFailed)
  }

  activate(conversation: Conversation): boolean {
    const owner = this.owner(conversation.id)
    if (!owner) return false
    this.select(owner.workspace, owner.tab.id)
    this.registry.focus(owner.workspace.window)
    return true
  }
  selected(win: W): Conversation | null | undefined {
    const state = this.workspaces.get(win.id)?.state
    return state?.tabs.find(tab => tab.id === state.selectedTabId)?.conversation
  }

  remove(windowId: number): void {
    this.workspaces.delete(windowId)
    this.restoring.delete(windowId)
  }

  restore(win: W, projectId: string, persist: boolean, useLast: boolean): Promise<ChatTabsState | null> {
    const current = this.workspaces.get(win.id)
    if (current?.state.projectId === projectId) {
      current.persist = persist
      return Promise.resolve(current.state)
    }
    const pending = this.restoring.get(win.id)
    if (pending?.projectId === projectId && pending.result) return pending.result
    const attempt: Restoration = { projectId }
    this.restoring.set(win.id, attempt)
    const result = logOp('chat tabs', `restore window=${win.id} project=${projectId}`, async () => {
      const saved = persist ? this.store.read(projectId) : undefined
      const entries = saved ? await Promise.all(saved.tabs.map(async tab => ({
        ...tab, conversation: tab.session ? await this.store.find(projectId, tab.session).catch(e => {
          log.warn('chat tabs', `restore tab skipped session=${tab.session!.id}: ${e instanceof Error ? e.message : String(e)}`)
          return null
        }) : null
      }))) : undefined
      const last = !saved && useLast ? await this.store.last(projectId) : null
      if (win.isDestroyed() || this.registry.projectOf(win) !== projectId || this.restoring.get(win.id) !== attempt) return null
      const keys = new Set<string>()
      const tabs = entries?.flatMap(({ id, session, conversation, draftId }) => {
        if (!conversation) return session ? [] : [{ ...newTab(), id }]
        const key = sessionKey(conversation)
        if (keys.has(key) || this.owner(key)) return []
        keys.add(key)
        return [{ ...this.toTab(conversation), id, draftId }]
      }) ?? (last && !this.owner(last.id) ? [this.toTab(last)] : [])
      if (!tabs.length) tabs.push(newTab())
      const selected = tabs.find(tab => tab.id === saved?.selectedTabId) ?? tabs[0]
      const state = { projectId, revision: ++this.revision, tabs, selectedTabId: selected.id }
      this.workspaces.set(win.id, { window: win, state, persist })
      this.layoutChanged(win)
      return state
    }).finally(() => {
      if (this.restoring.get(win.id) === attempt) this.restoring.delete(win.id)
    })
    attempt.result = result
    return result
  }

  change(win: W, projectId: string, action: ChatTabAction): ChatTabsState | null {
    return logOpSync('chat tabs', `${action.type} window=${win.id}`, () => {
      const workspace = this.workspaces.get(win.id)
      if (!workspace || workspace.state.projectId !== projectId) return null
      const { tabs, selectedTabId } = workspace.state
      if (action.type === 'select') {
        const tab = tabs.find(tab => tab.id === action.tabId)
        return tab ? this.select(workspace, tab.id) : workspace.state
      }
      if (action.type === 'close') {
        const index = tabs.findIndex(tab => tab.id === action.tabId)
        if (index < 0) return workspace.state
        const remaining = tabs.filter(tab => tab.id !== action.tabId)
        if (!remaining.length) remaining.push(newTab())
        const selected = action.tabId === selectedTabId ? remaining[Math.min(index, remaining.length - 1)].id : selectedTabId
        return this.commit(workspace, remaining, selected)
      }
      const { conversation, origin } = action
      if (conversation && conversation.projectId !== projectId) throw new Error(t('main:wrongProject'))
      const target = tabs.find(tab => tab.id === (origin?.tabId ?? selectedTabId))
      if (origin?.created && (!target || target.conversation)) return this.commit(workspace,
        tabs.map(tab => tab.draftId === origin.tabId ? { ...tab, draftId: undefined } : tab), selectedTabId, true, false)
      if (!target || (origin && (target.conversation?.id ?? null) !== origin.conversationId)) return workspace.state
      const owner = conversation ? this.owner(conversation.id) : undefined
      if (owner) {
        this.select(owner.workspace, owner.tab.id)
        if (owner.workspace !== workspace) this.registry.focus(owner.workspace.window)
        return workspace.state
      }
      const newValue = this.toTab(conversation)
      if (action.newTab) return this.commit(workspace, [...tabs, newValue], newValue.id)
      const draftId = origin?.created ? undefined : target.conversation ? target.draftId : target.id
      const replacement = conversation ? { ...newValue, id: origin ? target.id : newValue.id, draftId } : { ...newValue, id: draftId ?? newValue.id }
      const selected = selectedTabId === target.id ? replacement.id : selectedTabId
      return this.commit(workspace, tabs.map(tab => tab === target ? replacement : tab), selected)
    })
  }

  rekey(from: string, to: string, accountId: string, provider: Conversation['provider']): void {
    const activity = this.activity.get(from)
    if (activity) { this.activity.delete(from); this.activity.set(to, activity) }
    const source = this.conversation(from)
    if (!source) return
    const old = this.owner(from)
    if (!old) return
    const replacement = { ...source, id: to, leadAccountId: accountId, provider }
    const collision = this.owner(to)
    const { workspace, tab } = old
    if (collision && collision.workspace !== workspace) {
      this.change(collision.workspace.window, collision.workspace.state.projectId, { type: 'close', tabId: collision.tab.id })
    }
    const tabs = workspace.state.tabs.filter(item => item.id !== collision?.tab.id || item === tab)
      .map(item => item === tab ? { ...item, conversation: replacement, unread: item.unread + (collision?.tab.unread ?? 0) } : item)
    const selected = workspace.state.selectedTabId === collision?.tab.id ? tab.id : workspace.state.selectedTabId
    this.commit(workspace, tabs, selected, true, workspace.window.isFocused())
  }

  update(conversation: Conversation): void {
    const owned = this.owner(conversation.id)
    if (!owned) return
    const { workspace, tab } = owned
    this.commit(workspace, workspace.state.tabs.map(item => item === tab ? { ...item, conversation } : item), workspace.state.selectedTabId, false, false)
  }

  activityChanged(id: string, job: string, activity: boolean | WorkActivity, unread = false): void {
    const jobs = this.activity.get(id) ?? new Map<string, WorkActivity>()
    const work = typeof activity === 'boolean' ? { lead: activity } : activity
    if (workActivityLabel(work)) jobs.set(job, work); else jobs.delete(job)
    const workActivity = combineWorkActivity(jobs.values())
    if (jobs.size) this.activity.set(id, jobs); else this.activity.delete(id)
    const owned = this.owner(id)
    if (!owned) return
    const { workspace, tab } = owned
    const state = workspace.state
    const alert = unread && (state.selectedTabId !== tab.id || !workspace.window.isFocused())
    if (alert) this.flash(workspace.window, true)
    const previous = tab.workActivity
    if (!alert && tab.active === !!jobs.size && previous?.lead === workActivity.lead && previous?.worker === workActivity.worker
      && previous?.subagents === workActivity.subagents && previous?.background === workActivity.background
      && previous?.backgroundIds?.length === workActivity.backgroundIds?.length
      && previous?.backgroundIds?.every((id, index) => id === workActivity.backgroundIds?.[index]) !== false
      && previous?.backgroundTexts?.length === workActivity.backgroundTexts?.length
      && previous?.backgroundTexts?.every((text, index) => text === workActivity.backgroundTexts?.[index]) !== false) return
    this.commit(workspace, state.tabs.map(item => item === tab ? { ...item, active: !!jobs.size, workActivity, unread: item.unread + Number(alert) } : item),
      state.selectedTabId, false, false)
  }

  markRead(win: W): void {
    const workspace = this.workspaces.get(win.id)
    if (workspace) this.select(workspace, workspace.state.selectedTabId)
  }

  private toTab(conversation: Conversation | null): ChatTab {
    const jobs = conversation ? this.activity.get(conversation.id) : undefined
    return { ...newTab(), conversation, active: !!jobs, workActivity: jobs && combineWorkActivity(jobs.values()) }
  }

  private select(workspace: Workspace<W>, tabId: string): ChatTabsState {
    const tab = workspace.state.tabs.find(tab => tab.id === tabId)
    if (tabId === workspace.state.selectedTabId && !tab?.unread) return workspace.state
    return this.commit(workspace, workspace.state.tabs, tabId, tabId !== workspace.state.selectedTabId)
  }

  private commit(workspace: Workspace<W>, tabs: ChatTab[], selectedTabId: string, save = true, acknowledge = true): ChatTabsState {
    const { projectId } = workspace.state
    if (acknowledge) tabs = tabs.map(tab => tab.id === selectedTabId && tab.unread ? { ...tab, unread: 0 } : tab)
    if (save && workspace.persist) this.store.write(projectId, {
      selectedTabId,
      tabs: tabs.map(({ id, conversation, draftId }) => ({
        id, draftId, session: conversation ? { id: conversation.id, provider: conversation.provider, leadAccountId: conversation.leadAccountId } : null
      }))
    })
    const state = { projectId, revision: ++this.revision, tabs, selectedTabId }
    workspace.state = state
    if (acknowledge && !tabs.some(tab => tab.unread)) this.flash(workspace.window, false)
    this.registry.send([workspace.window], CHAT_TABS_EVENT, state)
    if (save) this.layoutChanged(workspace.window)
    return state
  }
}
