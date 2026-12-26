import { readFollowPreviewMode } from './previewLayout'

export type FollowKind = 'diff' | 'preview' | 'browser'
type ActivityKinds = Record<FollowKind, boolean>
const key = (project: string) => `hanul.activityKinds.${project}`

type ActivitySettings = { kinds: ActivityKinds; previous?: ActivityKinds }
const defaults: ActivityKinds = { diff: true, preview: true, browser: true }
export const noActivityKinds: ActivityKinds = { diff: false, preview: false, browser: false }

export const followsActivity = (kinds: ActivityKinds) => kinds.diff || kinds.preview || kinds.browser

function isActivityKinds(value: unknown): value is ActivityKinds {
  return !!value && typeof value === 'object' && ['diff', 'preview', 'browser'].every(kind =>
    typeof (value as Record<string, unknown>)[kind] === 'boolean')
}

export function readActivitySettings(project: string | null, legacyEnabled: boolean | undefined): {
  settings: ActivitySettings; migrate?: boolean
} {
  if (!project || legacyEnabled === undefined) return { settings: { kinds: noActivityKinds } }
  const started = performance.now()
  let saved
  try {
    saved = JSON.parse(localStorage.getItem(key(project)) ?? 'null')
  } catch (error) {
    console.warn('[따라보기] 보기 설정 읽기 오류', error)
  }
  if (isActivityKinds(saved?.kinds)) {
    return { settings: { kinds: saved.kinds, previous: isActivityKinds(saved.previous) && followsActivity(saved.previous) ? saved.previous : undefined } }
  }
  const previousMode = readFollowPreviewMode(project)
  const kinds = isActivityKinds(saved) ? saved : { diff: previousMode !== 'preview', preview: previousMode !== 'diff', browser: true }
  if (legacyEnabled) return { settings: { kinds } }
  console.info('[따라보기] 이전 꺼짐 설정 읽기 완료', Math.round(performance.now() - started), 'ms')
  return { settings: { kinds: noActivityKinds, previous: followsActivity(kinds) ? kinds : undefined }, migrate: true }
}

export function toggleActivitySettings(settings: ActivitySettings): ActivitySettings {
  return followsActivity(settings.kinds)
    ? { kinds: noActivityKinds, previous: settings.kinds }
    : { ...settings, kinds: settings.previous ?? defaults }
}

export function saveActivitySettings(project: string, settings: ActivitySettings, reason: string): void {
  const started = performance.now()
  console.info('[따라보기] 보기 설정 저장 시작', reason)
  try {
    localStorage.setItem(key(project), JSON.stringify(settings))
    console.info('[따라보기] 보기 설정 저장 완료', reason, settings.kinds, Math.round(performance.now() - started), 'ms')
  } catch (error) {
    console.warn('[따라보기] 보기 설정 저장 오류', reason, error)
  }
}
