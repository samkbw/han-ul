import { useEffect, useRef, useState } from 'react'
import { api, errText } from '../api'
import { workspaceKindVisible, type useFileWorkspace } from '../workspace/useFileWorkspace'
import type { GitDiffRequest } from '@shared/ipc-types'
import { followDiffTab, setFollowDiff } from './diffTabs'
import type { FollowGroup } from './gitLink'
import { lineDiffCounts } from './lineCounts'
import { followDiffVisible } from '../workspace/activeFile'
import { activityKind, latestActivityTab } from '../workspace/activityTabs'
import type { PaneRemoval } from '../workspace/types'
import { followsActivity, readActivitySettings, saveActivitySettings, toggleActivitySettings, type FollowKind } from './activityKinds'
import {
  codeFile, followDelay, latestFile, readTurnComparison, readTurnGitStatus, recordChange, trackedChange,
  FOLLOW_DIFF_KEY, FOLLOW_TURN_SETTLE_MS, pinnedFollowDiffKey, type ChangedFile, type PinnedFollowDiff, type TurnBasis
} from './changes'

export type TurnCount = [added: number, deleted: number]
type Turn = {
  id: string; projectId: string; key: string; title: string; files: Map<string, ChangedFile>; basis: TurnBasis
  startedAt: number; end?: { time: number; lastGroup: number }; taskId?: string; confirmedFiles: Set<string>
}
type ConversationWork = { groups: Turn[]; teamOwners: Map<string, Turn>; retiredTasks: Set<string> }
const WORK_LIMIT = 10
const emptyBasis = (): TurnBasis => ({ editor: new Map(), beforeStatus: new Set() })
const leadWork = (work?: ConversationWork) => work?.groups.find(group => !group.taskId)
// 리드 작업 묶음은 파일이 하나라도 바뀌어야 AI 작업 목록에 올린다
const listed = (group: Turn) => !!group.taskId || group.files.size > 0

function trimWork(work: ConversationWork) {
  const { groups, teamOwners, retiredTasks } = work
  // 끝난 빈 리드 묶음은 목록에 안 보이므로 정리한다(가장 최근 리드 묶음은 늦은 파일 이벤트를 받으려고 남긴다)
  const latestLead = leadWork(work)
  for (let i = groups.length - 1; i >= 0; i--) {
    if (groups[i] !== latestLead && groups[i].end && !listed(groups[i])) groups.splice(i, 1)
  }
  // 10개 제한은 목록에 보이는 묶음(바뀐 파일이 있는 묶음)만 센다
  while (groups.filter(listed).length > WORK_LIMIT) {
    const oldest = groups.findLastIndex(group => group.end && listed(group))
    if (oldest === -1) break
    const [removed] = groups.splice(oldest, 1)
    if (removed.taskId) retiredTasks.add(removed.taskId)
    for (const path of removed.files.keys()) if (teamOwners.get(path) === removed) teamOwners.delete(path)
  }
}

export function useFollow(tabs: ReturnType<typeof useFileWorkspace>, projectId: string | null,
  conversationId: string | undefined, conversationKey: string | undefined, viewKey: (id: string) => string, gitVisible: boolean, projectWide = false) {
  const [legacyEnabled, setLegacyEnabled] = useState<boolean>()
  const [view, setView] = useState(() => ({ projectId, legacyEnabled, ...readActivitySettings(projectId, legacyEnabled) }))
  const activeView = view.projectId === projectId && view.legacyEnabled === legacyEnabled
    ? view
    : { projectId, legacyEnabled, ...readActivitySettings(projectId, legacyEnabled) }
  if (activeView !== view) setView(activeView)
  const { settings, migrate } = activeView
  const { kinds } = settings
  const enabled = followsActivity(kinds)
  const current = useRef({ tabs, conversationKey, viewKey, gitVisible })
  current.current = { tabs, conversationKey, viewKey, gitVisible }
  const userPicked = useRef(new Set<string>())
  const pauseKey = (key?: string) => (projectWide ? projectId : key) ?? ''
  const navigation = useRef<() => void>(() => {})
  const resume = useRef<() => void>(() => {})
  const pickTurn = useRef<(path: string, groupId?: string) => void>(() => {})
  const pickGit = useRef<(request: GitDiffRequest, path: string, label: string) => void>(() => {})
  const turn = useRef<Turn | undefined>(undefined)
  const projectKey = useRef<string | undefined>(undefined)
  const groupSequence = useRef(0)
  const resumeTurn = useRef<(id: string, key: string) => () => void>(() => () => {})
  const countReads = useRef(new Map<string, ChangedFile>())
  const [turnCounts, setTurnCounts] = useState<ReadonlyMap<string, TurnCount>>(new Map())
  const [files, setFiles] = useState<ChangedFile[]>([])
  const workByConversation = useRef(new Map<string, ConversationWork>())
  const [, refreshGroups] = useState(0)
  const notifyGroups = () => refreshGroups(value => value + 1)
  const workFor = (project: string, key: string) => workByConversation.current.get(JSON.stringify([project, key]))
  const workRunning = (key?: string) => {
    if (!projectId) return false
    const works = projectWide ? workByConversation.current.values() : [key ? workFor(projectId, key) : undefined]
    for (const work of works) {
      if (work?.groups.some(group => group.projectId === projectId && !group.end)) return true
    }
    return false
  }
  const leavePreview = useRef<(() => void) | undefined>(undefined)
  const [reveal, setReveal] = useState(0)
  const [unseen, setUnseen] = useState(false)
  const kindSettings = useRef(kinds)
  kindSettings.current = kinds
  const updateSettings = (next: typeof settings, reason: string) => {
    if (!projectId || legacyEnabled === undefined) return
    kindSettings.current = next.kinds
    setView({ projectId, legacyEnabled, settings: next })
    saveActivitySettings(projectId, next, reason)
  }
  const setKind = (kind: FollowKind, value: boolean) =>
    updateSettings({ ...settings, kinds: { ...kindSettings.current, [kind]: value } }, kind)
  const toggle = () => updateSettings(toggleActivitySettings(settings), '눈 버튼')
  const canFollow = (kind: FollowKind) => kindSettings.current[kind]
    && !userPicked.current.has(pauseKey(current.current.conversationKey ?? projectKey.current ?? turn.current?.key))

  useEffect(() => {
    let alive = true
    const started = performance.now()
    console.info('[따라보기] 이전 설정 읽기 시작')
    void api.invoke('settings.follow').then(value => {
      if (!alive) return
      setLegacyEnabled(value)
      console.info('[따라보기] 이전 설정 읽기 완료', Math.round(performance.now() - started), 'ms')
    }).catch(e => {
      if (!alive) return
      setLegacyEnabled(true)
      console.warn('[따라보기] 이전 설정 읽기 오류', errText(e))
    })
    return () => { alive = false }
  }, [])
  useEffect(() => {
    if (projectId && migrate) saveActivitySettings(projectId, settings, '이전 설정 이전')
  }, [projectId, migrate, settings])

  useEffect(() => {
    const showTurn = (value: Turn | undefined) => {
      turn.current = value
      countReads.current.clear()
      setTurnCounts(new Map())
      setFiles(value ? [...value.files.values()].reverse() : [])
    }
    showTurn(undefined)
    projectKey.current = undefined
    let alive = true, active = false, settling = false, turnSignals = 0
    let finalizing: Promise<void> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined, endTimer: ReturnType<typeof setTimeout> | undefined
    let shown: { path: string; since: number } | undefined
    let sequence = 0, opening: number | undefined
    const pending = new Map<string, ChangedFile>()
    const pendingTeam = new Map<string, Turn>()
    const previous = new Map<string, string>()
    const pinnedReads = new Map<string, Promise<unknown>>()
    let manualOpening: number | undefined
    const scope = () => current.current.conversationKey ?? projectKey.current ?? turn.current?.key
    const pickedFor = (key = scope()) => userPicked.current.has(pauseKey(key))
    const setUserPicked = (value: boolean) => {
      const key = pauseKey(scope())
      if (!key || userPicked.current.has(key) === value) return
      if (value) userPicked.current.add(key)
      else userPicked.current.delete(key)
      notifyGroups()
      console.info('[따라보기]', value ? 'AI 작업 탭이 모든 칸에서 숨겨져 멈춤' : '멈춤 해제')
    }
    const startTurn = (project: string, key: string, options: { startedAt?: number; taskId?: string; taskTitle?: string; resumed?: boolean } = {}): Turn => {
      const { startedAt = Date.now(), taskId, taskTitle, resumed } = options
      const basis = emptyBasis()
      const id = String(++groupSequence.current)
      const time = new Date(startedAt).toLocaleTimeString('ko-KR', { hour12: false })
      const title = taskId ? taskTitle ?? '팀원 작업' : `리드 작업 · ${time} (#${id})`
      const group: Turn = { id, projectId: project, key, title, startedAt, taskId, files: new Map(), basis, confirmedFiles: new Set() }
      const scope = JSON.stringify([project, key])
      let work = workByConversation.current.get(scope)
      if (!work) {
        work = { groups: [], teamOwners: new Map(), retiredTasks: new Set() }
        workByConversation.current.set(scope, work)
      }
      if (!taskId) for (const [path, owner] of work.teamOwners) {
        if (owner.end) work.teamOwners.delete(path)
      }
      const index = work.groups.findIndex(previous => previous.startedAt <= startedAt)
      work.groups.splice(index === -1 ? work.groups.length : index, 0, group)
      trimWork(work)
      notifyGroups()
      if (resumed) return group
      const { tabs } = current.current
      for (const tab of tabs.tabs) {
        if (tab.projectId !== project || tab.outside) continue
        const text = tabs.models.current.get(tab.id)?.diskText
        if (text !== undefined) basis.editor.set(tab.relPath, text)
      }
      const started = performance.now()
      console.info('[따라보기] 작업 시작 Git 상태 읽기 시작', group.id)
      void readTurnGitStatus(api.invoke, project).then(result => {
        basis.git = result
        console.info('[따라보기] 작업 시작 Git 상태 읽기 완료', result.size, '개 저장소', Math.round(performance.now() - started), 'ms')
      }).catch(e => console.info('[따라보기] 작업 시작 Git 상태 읽기 오류', errText(e)))
      return group
    }
    const complete = (group: Turn, work?: ConversationWork) => {
      group.end = { time: Date.now(), lastGroup: groupSequence.current }
      if (work) trimWork(work)
      if (group.projectId === projectId && !workRunning(group.key) && userPicked.current.delete(pauseKey(group.key))) {
        console.info('[따라보기] 진행 중인 작업이 모두 종료되어 멈춤 해제')
      }
      notifyGroups()
    }
    const present = (manual: boolean) => {
      const w = current.current.tabs.workspace
      if (!manual && !kindSettings.current.diff) return false
      w.open(followDiffTab, { preview: true, background: !manual })
      const visible = manual || workspaceKindVisible(w.state, 'activity')
      setUnseen(!visible)
      return visible
    }
    const stopOpening = (keepTeam = false) => {
      clearTimeout(timer)
      if (keepTeam) {
        for (const path of pending.keys()) if (!pendingTeam.has(path)) pending.delete(path)
      } else {
        pending.clear()
        pendingTeam.clear()
      }
      previous.clear()
      sequence++
      opening = undefined
      manualOpening = undefined
      leavePreview.current = undefined
    }
    const open = async (candidates: ChangedFile[], mode: 'auto' | 'final', selected?: Turn, before?: string) => {
      if (!projectId) return
      const request = ++sequence, started = performance.now()
      opening = request
      const isCurrent = () => alive && request === sequence
      const finish = () => {
        if (opening !== request) return
        opening = undefined
        leavePreview.current = undefined
        schedule()
      }
      for (const file of candidates) {
        console.info('[따라보기] 인라인 비교 시작', mode, file.path)
        try {
          const diff = await readTurnComparison(api.invoke, projectId, file, selected?.basis ?? emptyBasis(), { previous: before })
          if (!isCurrent()) return
          if (!kindSettings.current.diff || pickedFor()) break
          if (!diff || (mode === 'auto' && pending.get(file.path)?.kind === 'unlink')) continue
          const onPresented = (visible: boolean) => {
            if (!isCurrent() || opening !== request) return
            if (visible && shown?.path !== file.path) shown = { path: file.path, since: performance.now() }
            console.info('[따라보기] 인라인 비교 완료', file.path, Math.round(performance.now() - started), 'ms')
            finish()
          }
          leavePreview.current = () => onPresented(false)
          setFollowDiff({ ...diff, projectId, path: file.path, started, onPresented, groupId: selected?.id })
          if (!present(false)) { onPresented(false); return }
          return
        } catch (e) {
          if (!isCurrent()) return
          console.info('[따라보기] 인라인 비교 읽기 오류', file.path, errText(e))
        }
      }
      finish()
    }
    const schedule = () => {
      clearTimeout(timer)
      if (settling || finalizing) return
      if (!kindSettings.current.diff || pickedFor()) {
        pending.clear(); pendingTeam.clear(); previous.clear(); return
      }
      const file = latestFile(pending)
      if (!file) { pending.clear(); pendingTeam.clear(); previous.clear(); return }
      const delay = current.current.tabs.ready ? followDelay(shown, file.path, performance.now()) : 100
      if (delay) { timer = setTimeout(schedule, delay); return }
      const before = previous.get(file.path)
      const selected = pendingTeam.get(file.path) ?? (active ? turn.current : undefined)
      pending.clear()
      pendingTeam.clear()
      previous.clear()
      void open([file], 'auto', selected, before)
    }
    navigation.current = () => {
      if (!followsActivity(kindSettings.current) || pickedFor() || !workRunning(scope())) return
      setUserPicked(true)
      stopOpening()
    }
    resume.current = () => {
      if (!pickedFor()) return
      setUserPicked(false)
      const { workspace } = current.current.tabs
      const latest = latestActivityTab(workspace.state)
      if (latest) workspace.activate(latest.id)
      else workspace.dispatch({ type: 'selectKind', kind: 'activity', inPane: true })
      if (latest && activityKind(latest) !== 'diff') return
      const key = scope()
      const group = [turn.current, ...(projectId && key ? workFor(projectId, key)?.groups ?? [] : [])]
        .filter((item): item is Turn => !!item && item.key === scope() && (!item.end || item === turn.current && settling))
        .find(item => item.files.size > 0)
      if (group && kindSettings.current.diff) void open([...group.files.values()].reverse(), 'auto', group)
    }
    const openGit = (path: string, label: string, request?: GitDiffRequest, group?: Turn) => {
      if (!projectId) return
      clearTimeout(timer)
      leavePreview.current = undefined
      const picked = ++sequence, started = performance.now()
      opening = manualOpening = picked
      console.info('[따라보기] Git 파일 비교 시작', path, label)
      const read = async () => {
        const target = request ?? await api.invoke('git.diffFile', projectId, path)
        if (!target) throw new Error('프로젝트 안에 비교할 Git 저장소를 찾을 수 없습니다.')
        return api.invoke('git.diff', projectId, target)
      }
      void read().then(diff => {
        if (!alive || picked !== sequence || (group && scope() !== group.key)) return
        setFollowDiff({ ...diff, projectId, path, started, onPresented: () => {}, label, groupId: group?.id })
        if (present(true)) {
          shown = { path, since: performance.now() }
          setReveal(value => value + 1)
        }
        console.info('[따라보기] Git 파일 비교 완료', path, Math.round(performance.now() - started), 'ms')
      }).catch(e => { if (alive && picked === sequence) console.info('[따라보기] Git 비교 읽기 오류', path, errText(e)) })
        .finally(() => { if (manualOpening === picked) manualOpening = undefined; if (opening === picked) { opening = undefined; schedule() } })
    }
    pickTurn.current = (path, groupId) => {
      const key = scope()
      if (!projectId || !key) return
      const work = workFor(projectId, key)
      const group = groupId === undefined ? leadWork(work) : work?.groups.find(group => group.id === groupId)
      if (group?.files.has(path)) openGit(path, 'HEAD ↔ 작업 파일', undefined, group)
    }
    pickGit.current = (request, path, label) => openGit(path, label, request)
    const collect = (work: Turn, path: string, kind: ChangedFile['kind']) => {
      if (!work.basis.git) work.basis.beforeStatus.add(path)
      const wasListed = listed(work)
      recordChange(work.files, path, kind)
      // 처음 목록에 오를 때도 같은 10개 제한을 적용한다
      if (!wasListed) { const conversation = workFor(work.projectId, work.key); if (conversation) trimWork(conversation) }
      if (work === turn.current) setFiles([...work.files.values()].reverse())
      notifyGroups()
    }
    const refreshPinned = (path: string, kind: ChangedFile['kind'], work?: Turn, before?: string) => {
      const { workspace, ready } = current.current.tabs
      if (!projectId || !ready) return
      const key = pinnedFollowDiffKey(path)
      const pinned = Object.values(workspace.state.tabs).filter(tab => tab.kind === 'diff' && tab.key === key && tab.pinned)
      if (!pinned.length) return
      const previous = (pinned[0].state as PinnedFollowDiff).modified
      const started = performance.now()
      console.info('[따라보기] 고정 탭 갱신 시작', path)
      const read = readTurnComparison(api.invoke, projectId, { path, kind, count: 1 }, work?.basis ?? emptyBasis(), { previous: before ?? previous })
      pinnedReads.set(path, read)
      const isCurrent = () => alive && pinnedReads.get(path) === read
      void read.then(diff => {
        if (!isCurrent() || !diff) return
        workspace.dispatch({ type: 'refreshFollowFile', ids: pinned.map(tab => tab.id), comparison: { ...diff, type: 'follow-file', path } })
        console.info('[따라보기] 고정 탭 갱신 완료', path, Math.round(performance.now() - started), 'ms')
      }).catch(e => { if (isCurrent()) console.info('[따라보기] 고정 탭 갱신 오류', path, errText(e)) })
        .finally(() => { if (pinnedReads.get(path) === read) pinnedReads.delete(path) })
    }
    const queue = (relPath: string, kind: ChangedFile['kind'], team?: Turn, before?: string) => {
      if (!kindSettings.current.diff || pickedFor(team?.key ?? (active ? turn.current?.key : undefined)) || !codeFile(relPath) || (!team && (settling || finalizing))) return
      if (before !== undefined && !previous.has(relPath)) previous.set(relPath, before)
      recordChange(pending, relPath, kind)
      if (team) pendingTeam.set(relPath, team)
      else pendingTeam.delete(relPath)
      if (!opening) schedule()
    }
    const offFs = api.onFsChanged(event => {
      const { relPath, kind, gitIgnored } = event
      if (event.projectId !== projectId || !trackedChange(relPath, kind, gitIgnored)) return
      const key = (active || settling) ? turn.current?.key : scope()
      const owner = key && workFor(event.projectId, key)?.teamOwners.get(relPath)
      const team = owner && (!owner.end || Date.now() - owner.end.time <= FOLLOW_TURN_SETTLE_MS) ? owner : undefined
      const lead = (active || settling) && turn.current
      if (lead && (!team || lead.confirmedFiles.has(relPath))) {
        collect(lead, relPath, kind)
      }
      const { tabs } = current.current
      const tab = tabs.tabs.find(tab => tab.projectId === projectId && tab.relPath === relPath && !tab.outside)
      const ownerTurn = lead && active && lead.confirmedFiles.has(relPath) ? undefined : team
      const before = tab && tabs.models.current.get(tab.id)?.diskText
      refreshPinned(relPath, kind, ownerTurn ?? (lead || undefined), before)
      queue(relPath, kind, ownerTurn, before)
    })
    const endTurn = (wasPaused: boolean) => {
      const key = turn.current?.key
      active = false
      settling = true
      if (!wasPaused && manualOpening === undefined) stopOpening(true)
      const finish = () => {
        if (!current.current.tabs.ready) { endTimer = setTimeout(finish, 100); return }
        settling = false
        const candidates = [...(turn.current?.files.values() ?? [])].reverse()
        if (wasPaused || pickedFor(key)) return
        if (manualOpening !== undefined) return
        if (!kindSettings.current.diff || !candidates.length) { schedule(); return }
        const display = open(candidates, 'final', turn.current)
        finalizing = display
        void display.finally(() => {
          if (finalizing !== display) return
          finalizing = undefined
          if (!opening) schedule()
        })
      }
      // 감시기가 파일 저장 안정화 뒤에 보내는 마지막 변경까지 받는다.
      endTimer = setTimeout(finish, FOLLOW_TURN_SETTLE_MS)
    }
    const activateLead = (lead: Turn) => {
      clearTimeout(endTimer)
      stopOpening()
      active = true; settling = false; finalizing = undefined
      if (projectWide) projectKey.current = lead.key
        showTurn(lead)
    }
    const offChat = api.onChatEvent(({ conversationId: id, event, taskId, taskTitle, projectId: sourceProject, projectFile, startedAt }) => {
      if (!sourceProject) return
      const key = current.current.viewKey(id)
      const work = workFor(sourceProject, key)
      const lead = leadWork(work)
      const selectedKey = current.current.conversationKey
      const followsProject = sourceProject === projectId
      const followsConversation = followsProject && (!selectedKey || key === selectedKey || key === turn.current?.key)
      if (taskId) {
        let team = work?.groups.find(group => group.taskId === taskId)
        const starting = event.t === 'task' && (!team || !!team.end)
          || !team && event.t === 'file' && !work?.retiredTasks.has(taskId)
        if (!team && starting) {
          work?.retiredTasks.delete(taskId)
          team = startTurn(sourceProject, key, { taskId, taskTitle })
          console.info('[따라보기] 팀원 작업 수집 시작', taskId)
        }
        if (!team) return
        if (event.t === 'task') team.end = undefined
        if (starting && followsProject && projectWide && !active && !settling) projectKey.current = key
        if (event.t === 'idle' && !team.end) {
          complete(team, work)
          console.info('[따라보기] 팀원 작업 수집 완료', taskId, team.files.size, '개')
        }
        if (event.t !== 'file' || !projectFile) return
        const kind = event.change === 'create' ? 'add' : event.change === 'delete' ? 'unlink' : 'change'
        if (!trackedChange(projectFile, kind)) return
        workFor(sourceProject, key)?.teamOwners.set(projectFile, team)
        collect(team, projectFile, kind)
        if (followsProject) refreshPinned(projectFile, kind, team)
        // 늦게 도착한 팀원 파일 이벤트는 작업 시간이 겹친 리드 묶음에만 적용한다.
        const owner = work?.groups.find(group => !group.taskId && group.files.has(projectFile) &&
          (!group.end || Number(team.id) <= group.end.lastGroup) &&
          (!team.end || Number(group.id) <= team.end.lastGroup) && !group.confirmedFiles.has(projectFile))
        if (owner?.files.delete(projectFile)) {
          if (owner === turn.current) {
            countReads.current.delete(projectFile)
            setTurnCounts(value => { const next = new Map(value); next.delete(projectFile); return next })
            setFiles([...owner.files.values()].reverse())
          }
        }
        if (followsConversation) queue(projectFile, kind, team)
        return
      }
      if (event.t === 'file' && projectFile && lead &&
        (!lead.end || Date.now() - lead.end.time <= FOLLOW_TURN_SETTLE_MS)) {
        const kind = event.change === 'create' ? 'add' : event.change === 'delete' ? 'unlink' : 'change'
        if (!trackedChange(projectFile, kind)) return
        lead.confirmedFiles.add(projectFile)
        if (followsProject) refreshPinned(projectFile, kind, lead)
        if (!lead.files.has(projectFile) && (lead !== turn.current || work?.teamOwners.has(projectFile))) {
          collect(lead, projectFile, kind)
        }
      }
      if (event.t !== 'turnState') return
      if (followsConversation) turnSignals++
      if (event.active) {
        const next = lead && !lead.end ? lead : startTurn(sourceProject, key, { startedAt })
        if (next !== lead) console.info('[따라보기] 턴 변경 수집 시작', id)
        if (followsConversation && (!active || turn.current !== next)) activateLead(next)
      } else if (lead && !lead.end) {
        const wasPaused = pickedFor(key)
        complete(lead, work)
        console.info('[따라보기] 턴 변경 수집 완료', id, lead.files.size, '개')
        if (followsProject && active && turn.current === lead) endTurn(wasPaused)
      }
    })
    resumeTurn.current = (id, key) => {
      if (!projectId) return () => {}
      let listening = true
      const seen = turnSignals
      if (!turn.current) void api.invoke('chat.snapshot', id).then(snapshot => {
        if (!alive || !listening || seen !== turnSignals || snapshot.switching) return
        const work = workFor(projectId, key)
        const lead = leadWork(work)
        if (snapshot.active) {
          activateLead(lead && !lead.end ? lead : startTurn(projectId, key, { startedAt: snapshot.startedAt, resumed: true }))
        } else if (lead && !lead.end) complete(lead, work)
      }).catch(e => { if (alive && listening) console.info('[따라보기] 턴 상태 읽기 오류', errText(e)) })
      return () => { listening = false }
    }
    let cancelResume: (() => void) | undefined
    if (projectWide && projectId) {
      const seen = turnSignals
      void api.invoke('follow.activeLead', projectId).then(id => {
        if (alive && id && seen === turnSignals) cancelResume = resumeTurn.current(id, current.current.viewKey(id))
      }).catch(e => { if (alive) console.info('[따라보기] 프로젝트 턴 읽기 오류', errText(e)) })
    }
    return () => {
      alive = false
      cancelResume?.()
      userPicked.current.clear()
      navigation.current = () => {}
      resume.current = () => {}
      turn.current = undefined
      stopOpening()
      clearTimeout(endTimer)
      offChat()
      offFs()
      pickTurn.current = () => {}
      pickGit.current = () => {}
      resumeTurn.current = () => () => {}
    }
  }, [projectId, projectWide])

  useEffect(() => {
    if (conversationId && conversationKey) return resumeTurn.current(conversationId, conversationKey)
  }, [projectId, conversationId, conversationKey])

  useEffect(() => {
    if (!followDiffVisible(tabs.workspace.state)) leavePreview.current?.()
  }, [tabs.workspace.state])

  useEffect(() => {
    const state = tabs.workspace.state
    if (projectId && tabs.ready && workspaceKindVisible(state, 'activity')) {
      setUnseen(false)
    }
  }, [tabs.workspace.state, tabs.ready, projectId])

  useEffect(() => {
    const selected = turn.current
    if (!gitVisible || !projectId || selected?.projectId !== projectId || !files.length) return
    const timer = setTimeout(() => {
      if (!current.current.gitVisible || turn.current !== selected) return
      const changed = files.filter(file => selected.files.get(file.path) === file && countReads.current.get(file.path) !== file)
      if (!changed.length) return
      const started = performance.now()
      console.info('[따라보기] 이번 작업 줄 수 읽기 시작', changed.length, '개')
      void Promise.all(changed.map(async file => {
        countReads.current.set(file.path, file)
        let count: TurnCount | undefined
        try {
          const diff = await readTurnComparison(api.invoke, projectId, file, selected.basis, { knownOnly: true })
          if (diff) count = lineDiffCounts(diff.original, diff.modified)
        } catch (e) {
          console.info('[따라보기] 이번 작업 줄 수 읽기 오류', file.path, errText(e))
        }
        return { file, count }
      })).then(results => {
        if (turn.current !== selected) return
        const valid = results.filter(({ file }) => selected.files.get(file.path) === file)
        if (!valid.length) return
        setTurnCounts(previous => {
          const next = new Map(previous)
          for (const { file, count } of valid) {
            if (count) next.set(file.path, count)
            else next.delete(file.path)
          }
          return next
        })
        console.info('[따라보기] 이번 작업 줄 수', valid.length, '개', Math.round(performance.now() - started), 'ms')
      })
    }, 500)
    return () => clearTimeout(timer)
  }, [files, gitVisible, projectId])

  const visibleKey = conversationKey ?? projectKey.current
  const pauseScope = visibleKey ?? turn.current?.key
  const work = projectId && visibleKey ? workFor(projectId, visibleKey) : undefined
  const groups: FollowGroup[] = work?.groups.filter(listed).map(({ id, title, taskId, files }) => ({
    id, title, team: !!taskId, files: [...files.values()].reverse()
  })) ?? []
  const visibleCounts = turn.current && turn.current === leadWork(work) ? turnCounts : new Map<string, TurnCount>()
  const paused = enabled && userPicked.current.has(pauseKey(pauseScope)) && workRunning(pauseScope)
  // 버튼이 보일 값: 저장된 설정이 켜져 있어도 멈춘 동안에는 꺼짐이다. 멈춘 버튼을 누르면 다시 따라본다
  const following: Record<FollowKind, boolean> = { diff: kinds.diff && !paused, preview: kinds.preview && !paused, browser: kinds.browser && !paused }
  const switchKind = (kind: FollowKind) => {
    if (following[kind]) return setKind(kind, false)
    if (!kinds[kind]) setKind(kind, true)
    if (paused) resume.current()
  }
  const switchAll = () => paused ? resume.current() : toggle()
  return { enabled, settingsReady: legacyEnabled !== undefined, toggle, unseen, kinds, setKind, canFollow, paused, following, active: enabled && !paused, switchKind, switchAll,
    userNavigation: () => navigation.current(), resume: () => resume.current(), turnCounts: visibleCounts, pickTurn, pickGit, groups, reveal, revealEditor: () => setReveal(value => value + 1),
  }
}
