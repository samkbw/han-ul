// 미리 만들어 둔 창(예비 창): 이 PC에서 렌더러 프로세스를 새로 띄우는 데 수 초가 걸려,
// 숨긴 창에 화면까지 미리 불러 두고 새 창·방 창을 열 때 꺼내 쓴다. 창 종류·방은 IPC(window.assignment)로 알려 준다.
import type { WindowAssignment } from '../../shared/ipc-types'
import type { WindowKind } from '../window'
import { log } from '../log'

/** 예비 창 종류: webviewTag가 다른 창끼리 섞지 않는다(본창만 webview 켬). 미니 창은 따로 숨긴 채 만들어 둔다 */
export type SpareProfile = 'main' | 'basic'
export const profileOf = (kind: WindowKind): SpareProfile => kind === 'main' ? 'main' : 'basic'

interface SpareWindow { readonly id: number; isDestroyed(): boolean; once(event: 'closed' | 'ready-to-show', cb: () => void): unknown }

/** 종류별 예비 창 하나씩. 꺼내면 비고, fill로 다시 만든다 */
export class SparePool<W extends SpareWindow> {
  private spares = new Map<SpareProfile, { win: W; created: number; ready: boolean }>()
  constructor(private create: (profile: SpareProfile) => W, private now: () => number = () => performance.now()) {}
  fill(profile: SpareProfile): void {
    const open = this.spares.get(profile)
    if (open && !open.win.isDestroyed()) return
    const created = this.now(), win = this.create(profile), entry = { win, created, ready: false }
    this.spares.set(profile, entry)
    log.info('window', `spare ${profile} window ${win.id} create`)
    win.once('ready-to-show', () => { entry.ready = true; log.info('window', `spare ${profile} window ${win.id} ready ${Math.round(this.now() - created)}ms`) })
    win.once('closed', () => { if (this.spares.get(profile)?.win === win) this.spares.delete(profile) })
  }
  /** 예비 창을 꺼낸다(없으면 undefined). ready: 화면을 다 불러 바로 보일 수 있는지 */
  take(profile: SpareProfile): { win: W; ready: boolean } | undefined {
    const entry = this.spares.get(profile)
    this.spares.delete(profile)
    if (!entry || entry.win.isDestroyed()) { log.info('window', `spare ${profile}: none, creating new window`); return undefined }
    return { win: entry.win, ready: entry.ready }
  }
  has(win: unknown): boolean { return [...this.spares.values()].some(e => e.win === win) }
  all(): W[] { return [...this.spares.values()].map(e => e.win).filter(w => !w.isDestroyed()) }
}

/** 창마다 배정(종류·방). 화면은 배정을 받은 뒤에 그린다: 예비 창은 꺼낼 때, 새로 만든 창은 만들 때 배정한다 */
export class WindowAssignments {
  private values = new Map<number, WindowAssignment>()
  private waiters = new Map<number, ((a: WindowAssignment) => void)[]>()
  private rendering = new Map<number, () => void>()
  assign(contentsId: number, assignment: WindowAssignment, onRendered?: () => void): void {
    if (onRendered) this.rendering.set(contentsId, onRendered)
    this.values.set(contentsId, assignment)
    const waiting = this.waiters.get(contentsId) ?? []
    this.waiters.delete(contentsId)
    for (const resolve of waiting) resolve(assignment)
  }
  /** 배정될 때까지 기다린다(이미 배정됐으면 바로). 다시 읽기(새로 고침)도 같은 배정을 받는다 */
  wait(contentsId: number): Promise<WindowAssignment> {
    const value = this.values.get(contentsId)
    if (value) return Promise.resolve(value)
    return new Promise(resolve => this.waiters.set(contentsId, [...(this.waiters.get(contentsId) ?? []), resolve]))
  }
  pending(contentsId: number): boolean { return this.rendering.has(contentsId) }
  rendered(contentsId: number): void {
    const cb = this.rendering.get(contentsId)
    if (!cb) return
    this.rendering.delete(contentsId)
    log.info('window', `assignment rendered contents=${contentsId}`)
    cb()
  }
  forget(contentsId: number): void { this.values.delete(contentsId); this.waiters.delete(contentsId); this.rendering.delete(contentsId) }
}
