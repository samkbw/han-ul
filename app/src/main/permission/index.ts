import { t } from '../../shared/i18n'
import { homedir } from 'node:os'
import path from 'node:path'
import { events } from '../events'
import { log } from '../log'
import { realAbsolute, isInside } from '../projects/paths'
import type { PermissionAnswer, PermissionRequest } from '../adapters/types'

import { permissionRequester, type PermissionPopup } from '../../shared/ipc-types'
export type { PermissionPopup } from '../../shared/ipc-types'
// 고급 모드는 대화 ID, 메신저는 기존 창 번호를 대기열 키로 쓴다.
type Target = string | number | undefined
type Pending = { request: PermissionPopup; resolve: (answer: PermissionAnswer) => void; timer: ReturnType<typeof setTimeout>; started: number; target: Target }

const cancellations = new Map<string, () => void>()
export function cancelPermissionRequest(id: string): void { cancellations.get(id)?.() }

export function protect(request: PermissionRequest): { warning?: string } {
  // 계획 승인 카드는 아무것도 바꾸지 않는다. AI가 자기 폴더에 저장한 계획서 경로만 담겨 있어 경고 대상이 아니다.
  if (request.card?.type === 'plan') return {}
  const roots = [...['.claude', '.codex'].map(p => path.join(homedir(), p)), ...(request.accountHome ? [request.accountHome] : [])].map(p => realAbsolute(p))
  const strings: string[] = [request.detail]
  const visit = (value: unknown): void => {
    if (typeof value === 'string') strings.push(value)
    else if (value && typeof value === 'object') Object.entries(value).forEach(([key, item]) => { strings.push(key); visit(item) })
  }
  visit(request.raw)
  const cwd = request.cwd ?? (request.raw as { cwd?: unknown } | null)?.cwd
  const candidates = strings.flatMap(s => [s, ...Array.from(s.matchAll(/"([^"]+)"|'([^']+)'|([^\s"'`]+)/g), m => m[1] ?? m[2] ?? m[3])])
  const protectedPath = candidates.some(s => {
    const expanded = s.replace(/^~(?=[\\/])/, homedir())
    if (typeof cwd === 'string' && !path.isAbsolute(expanded)) {
      try { if (roots.some(root => isInside(root, realAbsolute(path.resolve(cwd, expanded))))) return true } catch { /* Inspect other input fields. */ }
    }
    if (path.isAbsolute(expanded)) {
      try { if (roots.some(root => isInside(root, realAbsolute(expanded.trim())))) return true } catch { /* Inspect command text below. */ }
    }
    return /(?:~|\$HOME|\$env:USERPROFILE|%USERPROFILE%)[\\/]\.(?:claude|codex)(?:[\\/\s"']|$)/i.test(s)
      || roots.some(root => s.toLowerCase().includes(root.toLowerCase()))
  })
  return { ...(protectedPath ? { warning: t('main:protectedFolder') } : {}) }
}

export function irreversible(request: PermissionRequest): boolean {
  const raw = request.raw as any
  const command = [request.detail, raw?.input?.command, raw?.command].filter(Boolean).join(' ')
  const changes = raw?.changes
  const deletions = changes && Object.values(changes).some((c: any) => c?.type === 'delete' || c?.kind === 'delete')
  return (request.kind === 'file' && request.tool !== 'Read' && request.fileAction !== 'create') || !!deletions || /delete|overwrite|remove.?item|^unlink$/i.test(request.tool)
    || /(?:^|[\s;&|])(rm|del|erase|Remove-Item|rmdir|rd)(?:\s|$)|git\s+reset\s+--hard|git\s+push\b[^\n]*(?:--force(?:-with-lease)?\b|-f\b)|(?:^|[^>])>(?!>)/i.test(command)
}

export function requestedFiles(request: PermissionRequest): string[] {
  const raw = request.raw as any
  const input = raw?.input
  const changes = raw?.changes ?? raw?.fileChanges
  return [...new Set<string>([
    ...[input?.file_path, input?.path, raw?.path, raw?.file_path].filter((p): p is string => typeof p === 'string'),
    ...(Array.isArray(changes) ? changes.flatMap((c: any) => typeof c?.path === 'string' ? [c.path] : [])
      : changes && typeof changes === 'object' ? Object.keys(changes) : [])
  ])]
}

function logRequest(request: PermissionRequest, conversationId?: string): void {
  const raw = request.raw as any
  const command = raw?.command ?? raw?.input?.command
  log.info('permission', `received ${JSON.stringify({
    id: request.id, requester: permissionRequester(request), conversationId,
    provider: request.provider, tool: request.tool,
    command, cwd: request.cwd ?? raw?.cwd, files: requestedFiles(request),
    network: raw?.networkApprovalContext, permissions: raw?.permissions, grantRoot: raw?.grantRoot
  })}`)
}

function logAnswer(id: string, answer: PermissionAnswer, reason: string, started: number): void {
  const decision = reason === 'server resolved' ? 'resolved' : typeof answer === 'object' ? answer.decision : answer
  log.info('permission', `complete ${id} decision=${decision} reason=${reason} duration=${Math.round(performance.now() - started)}ms`)
}

export class PermissionQueue {
  private pending: Pending[] = []
  private editorFiles: { path: string; dirty: boolean }[] = []
  setEditorFiles(files: { path: string; dirty: boolean }[]): void {
    this.editorFiles = files
    for (const pending of this.pending) pending.request.openFiles = this.openFiles(pending.request)
    for (const target of new Set(this.pending.map(p => p.target))) {
      if (typeof target === 'string') this.showConversation(target, this.currentConversation(target), false)
      else this.show(this.current(target), target)
    }
  }
  private openFiles(request: PermissionRequest): { path: string; dirty: boolean }[] {
    if (request.tool === 'Read' || request.kind === 'mcp') return []
    const raw = request.raw as any
    const cwd = request.cwd ?? (typeof raw?.cwd === 'string' ? raw.cwd : process.cwd())
    const files = requestedFiles(request).map(f => realAbsolute(path.resolve(cwd, f)).toLowerCase())
    return this.editorFiles.filter(f => files.includes(realAbsolute(f.path).toLowerCase())
      || (request.kind === 'command' && [f.path, path.relative(cwd, f.path)].filter(Boolean).some(p => request.detail.toLowerCase().includes(p.toLowerCase()))))
  }
  constructor(private show: (request: PermissionPopup | null, target?: number) => void, private timeoutMs = 10 * 60 * 1000,
    private targetOf: (request: PermissionRequest, conversationId?: string) => Target = () => undefined,
    private showConversation: (id: string, request: PermissionPopup | null, attention: boolean) => void = () => undefined) {}
  private head(target: Target): Pending | undefined { return this.pending.find(p => p.target === target) }

  request = (request: PermissionRequest, conversationId?: string): Promise<PermissionAnswer> => {
    const started = performance.now()
    logRequest(request, conversationId)
    const protection = protect(request)
    return new Promise(resolve => {
      let target: Target
      try { target = this.targetOf(request, conversationId) } catch (e) { log.warn('permission', `target ${request.id}: ${String(e)}`) }
      const pending: Pending = { target, request: { ...request, warning: protection.warning, openFiles: this.openFiles(request), canAlwaysAllow: !irreversible(request) && !protection.warning && !!request.canAlwaysAllow }, resolve, started,
        timer: setTimeout(() => this.finish(pending, 'deny', 'timeout'), this.timeoutMs) }
      cancellations.set(request.id, () => this.finish(pending, 'deny', 'server resolved'))
      this.pending.push(pending)
      const head = this.head(target) === pending
      if (typeof target === 'string') {
        if (head) this.publishConversation(target, pending)
      } else {
        events.emit('permission.requested', { ...request, conversationId })
        if (head) this.show(pending.request, target)
      }
    })
  }
  deny(request: PermissionRequest, reason: string, conversationId?: string): 'deny' {
    const started = performance.now()
    logRequest(request, conversationId)
    logAnswer(request.id, 'deny', reason, started)
    return 'deny'
  }
  /** 창 하나가 보일 첫 요청(그 창 것, 또는 창을 모르는 요청) */
  current(target?: number): PermissionPopup | null { return this.pending.find(p => p.target === target || p.target === undefined)?.request ?? null }
  currentConversation(id: string): PermissionPopup | null { return this.head(id)?.request ?? null }
  waitingConversations(): string[] {
    return [...new Set(this.pending.flatMap(p => typeof p.target === 'string' ? [p.target] : []))]
  }
  rekeyConversation(from: string, to: string): void {
    const moving = this.pending.filter(p => p.target === from)
    for (const p of moving) p.target = to
    if (moving.length) this.showConversation(to, this.currentConversation(to), false)
  }

  answer(id: string, answer: PermissionAnswer): void {
    if (typeof answer === 'object') {
      if (!answer || !['allow', 'deny'].includes(answer.decision)) throw new Error(t('main:invalidCard'))
      if (answer.answers !== undefined && (!answer.answers || Array.isArray(answer.answers) || typeof answer.answers !== 'object'
        || !Object.values(answer.answers).every(a => Array.isArray(a) && a.every(v => typeof v === 'string')))) throw new Error(t('main:invalidAnswers'))
      if (answer.message !== undefined && typeof answer.message !== 'string') throw new Error(t('main:invalidFeedback'))
      if (answer.content !== undefined && (!answer.content || Array.isArray(answer.content) || typeof answer.content !== 'object'
        || !Object.values(answer.content).every(v => ['string', 'number', 'boolean'].includes(typeof v) || Array.isArray(v) && v.every(x => typeof x === 'string')))) throw new Error(t('main:invalidInput'))
    } else if (answer !== 'allow' && answer !== 'deny' && answer !== 'always') throw new Error(t('main:invalidPermission'))
    const pending = this.pending.find(p => p.request.id === id)
    if (pending && this.head(pending.target) === pending) {
      if (typeof answer === 'object' && !pending.request.card) throw new Error(t('main:notCardAnswer'))
      if (typeof answer === 'object' && answer.content !== undefined && pending.request.card?.type !== 'elicitation') throw new Error(t('main:notInputAnswer'))
      if (answer === 'always' && !pending.request.canAlwaysAllow) throw new Error(t('main:alwaysUnavailable'))
      this.finish(pending, answer, 'user')
    }
  }
  denySession(sessionId: string): void {
    const scopedHeads = new Set<string>()
    for (const p of [...this.pending]) {
      if (p.request.sessionId !== sessionId) continue
      if (typeof p.target === 'string') {
        if (this.head(p.target) === p) scopedHeads.add(p.target)
        this.finish(p, 'deny', 'session stopped', false)
      } else this.finish(p, 'deny', 'session stopped')
    }
    for (const id of scopedHeads) this.publishConversation(id, this.head(id))
  }
  denyAll(reason: string): void {
    const all = this.pending.splice(0)
    for (const p of all) this.settle(p, 'deny', reason)
    const targets = new Set(all.map(p => p.target))
    if (!targets.size) this.show(null)
    for (const target of targets) {
      if (typeof target === 'string') this.showConversation(target, null, false)
      else this.show(null, target)
    }
  }
  /** 창 하나를 닫거나 다시 읽을 때: 그 창에 보인 요청만 거부한다 */
  denyTarget(target: number, reason: string): void {
    const mine = this.pending.filter(p => p.target === target)
    if (mine.length) log.info('permission', `deny ${mine.length} for window ${target}: ${reason}`)
    for (const p of mine) this.finish(p, 'deny', reason, false)
    // 창을 모르는 요청은 이 창에 보였을 수 있다: 남은 창(포커스된 창)에 다시 보인다
    const unknown = this.pending.find(p => p.target === undefined)
    if (unknown) this.show(unknown.request, undefined)
  }
  private finish(p: Pending, answer: PermissionAnswer, reason: string, publish = true): void {
    const index = this.pending.indexOf(p)
    if (index < 0) return
    const head = this.head(p.target) === p
    this.pending.splice(index, 1)
    this.settle(p, answer, reason)
    if (!head || !publish) return
    const next = this.head(p.target)
    if (typeof p.target === 'string') this.publishConversation(p.target, next)
    else this.show(next?.request ?? null, p.target)
  }

  private settle(p: Pending, answer: PermissionAnswer, reason: string): void {
    cancellations.delete(p.request.id)
    clearTimeout(p.timer)
    logAnswer(p.request.id, answer, reason, p.started)
    events.emit('permission.answered', { id: p.request.id, answer: typeof answer === 'object' ? answer.decision : answer === 'always' ? 'allow' : answer, reason })
    p.resolve(answer)
  }

  private publishConversation(id: string, pending?: Pending): void {
    if (pending) events.emit('permission.requested', { ...pending.request, conversationId: id, tabScoped: true })
    this.showConversation(id, pending?.request ?? null, !!pending)
  }
}
