// 화면 순수 로직(시험 대상): 실행할 때 열 창, 생각 깊이 목록, 복제 진행 상태
import { t } from '../../shared/i18n'
import type { CloneProgress, Effort, LoginStatus, ModelInfo, ModelList, Project, WindowRole } from '../../shared/ipc-types'

/** 실행할 때 열 창(권장·처음 값 본창) */
export const OPEN_ON_LAUNCH_OPTIONS: { value: WindowRole; label: string }[] = [
  { value: 'main', get label() { return t('workspace:appRecommended') } },
  { value: 'mini', get label() { return t('workspace:mini') } }
]

/** effort 값은 AI가 쓰는 공식 이름 그대로 보인다(한울이 이름을 붙이지 않음) */
export const effortLabel = (effort: Effort): string => effort

/** 'default'는 항상 맨 앞 한 번. 지금 값이 목록에 없으면 끝에 붙인다(사라진 값도 보이게). */
export function effortOptions(list: readonly string[], current?: Effort): { value: string; label: string }[] {
  const values = ['default', ...list.filter(v => v !== 'default')]
  const unique = values.filter((v, i) => values.indexOf(v) === i)
  if (current && !unique.includes(current)) unique.push(current)
  return unique.map(value => ({ value, label: effortLabel(value) }))
}

export interface CloneState { cloneId: string | null; lines: string[]; status: 'idle' | 'running' | 'done' | 'error' | 'cancelled'; error?: string; project?: Project }
export const CLONE_IDLE: CloneState = { cloneId: null, lines: [], status: 'idle' }
export const CLONE_MAX_LINES = 200
export type CloneAction = { t: 'start'; cloneId: string } | { t: 'event'; e: CloneProgress } | { t: 'cancel' } | { t: 'reset' }

/** 다른 복제의 이벤트·끝난 뒤 이벤트는 무시한다. git 진행 줄(\r 갱신)은 같은 단계면 마지막 줄을 바꾼다. */
export function cloneReducer(s: CloneState, a: CloneAction): CloneState {
  if (a.t === 'reset') return CLONE_IDLE
  if (a.t === 'start') return { cloneId: a.cloneId, lines: [], status: 'running' }
  if (a.t === 'cancel') return s.status === 'running' ? { ...s, status: 'cancelled' } : s
  const e = a.e
  if (e.cloneId !== s.cloneId || s.status !== 'running') return s
  let lines = s.lines
  const line = e.line.trim()
  if (line) {
    const stage = (l: string) => l.replace(/:.*$/, '')
    const last = lines[lines.length - 1]
    lines = last !== undefined && stage(last) === stage(line) && /%/.test(line) && /%/.test(last) ? [...lines.slice(0, -1), line] : [...lines, line]
    if (lines.length > CLONE_MAX_LINES) lines = lines.slice(-CLONE_MAX_LINES)
  }
  if (e.error) return { ...s, lines, status: 'error', error: e.error }
  if (e.done) return { ...s, lines, status: 'done', project: e.project }
  return { ...s, lines }
}

/** 주소 모양만 가볍게 본다(https·ssh·git@). 빈 값·공백 포함은 거절. */
export const looksLikeGitUrl = (url: string): boolean => /^(https?:\/\/|ssh:\/\/|git@)[^\s]+$/.test(url.trim())

// ---- 프로젝트 다루기 ----
/** 방금 연 프로젝트를 최근 목록 맨 위로(같은 것은 한 번만) */
export const openRecent = (list: readonly Project[], p: Project): Project[] => [p, ...list.filter(x => x.id !== p.id)]
/** 최근 목록에서만 뺀다(폴더·대화 기록은 그대로) */
export const removeRecent = (list: readonly Project[], id: string): Project[] => list.filter(x => x.id !== id)

export interface LeadStatus { provider: 'claude' | 'codex'; installed: boolean; login: LoginStatus; checking?: boolean }
/** 새 대화의 리드: 마지막에 쓴 AI가 쓸 수 있으면 그것, 아니면 쓸 수 있는 첫 AI(모델은 기본값), 없으면 null */
export function pickLead(statuses: readonly LeadStatus[], last: { provider: 'claude' | 'codex'; model: string } | null): { provider: 'claude' | 'codex'; model: string } | null {
  const ready = statuses.filter(s => s.checking || (s.installed && s.login !== 'logged_out'))
  if (last && ready.some(s => s.provider === last.provider)) return last
  return ready[0] ? { provider: ready[0].provider, model: 'default' } : null
}

/** 미니 모드 새 대화: 처음 보낼 때 한 번만 만든다(실패하면 다음에 다시 만든다). 열기만 해서는 만들지 않는다 */
export function lazyOnce<T, A extends unknown[] = []>(make: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
  let made: Promise<T> | null = null
  return (...args: A) => made ??= make(...args).catch(e => { made = null; throw e })
}

/** Levels the selected model accepts, from the CLI's per-model data. undefined = no per-model data (use the provider list). */
export function modelEfforts(list: ModelList | undefined, model: string): string[] | undefined {
  const info = findModel(list?.info ?? [], model)
  return info ? info.efforts : undefined
}
function findModel(info: ModelInfo[], value: string): ModelInfo | undefined {
  return info.find(m => m.value === value) ?? info.find(m => m.value !== 'default' && m.resolvedModel === value)
}

/** Claude keeps the current model visible and folds only when both groups have at least two options. */
export function modelOptions(list: ModelList | undefined, value: string): { shown: ModelInfo[]; folded: ModelInfo[]; current?: ModelInfo } {
  const info: ModelInfo[] = list?.info?.filter(m => !m.hidden)
    ?? (list?.models ?? []).map(m => ({ value: m, displayName: m === 'default' ? t('workspace:defaultModel') : m, efforts: [] }))
  const withDefault = info.some(m => m.value === 'default') || !(list?.models ?? []).includes('default') ? info
    : [{ value: 'default', displayName: t('workspace:defaultModel'), efforts: [] }, ...info]
  const current = findModel(withDefault, value)
  const folded = withDefault.filter(m => m.overflow && m !== current)
  const shown = withDefault.filter(m => !m.overflow || m === current)
  return folded.length >= 2 && shown.length >= 2
    ? { shown, folded, current }
    : { shown: withDefault, folded: [], current }
}
