import { readFollowPreviewMode } from './previewLayout'

export type FollowKind = 'diff' | 'preview' | 'browser' | 'addon'
type ActivityKinds = Record<FollowKind, boolean>
const key = (project: string) => `hanul.activityKinds.${project}`

type ActivitySettings = { kinds: ActivityKinds; previous?: ActivityKinds }
const defaults: ActivityKinds = { diff: true, preview: true, browser: true, addon: true }
export const noActivityKinds: ActivityKinds = { diff: false, preview: false, browser: false, addon: false }

export const followsActivity = (kinds: ActivityKinds) => kinds.diff || kinds.preview || kinds.browser || kinds.addon

function readKinds(value: unknown): ActivityKinds | undefined {
  if (!value || typeof value !== 'object') return
  const { diff, preview, browser, addon } = value as Partial<ActivityKinds>
  if (typeof diff !== 'boolean' || typeof preview !== 'boolean' || typeof browser !== 'boolean') return
  return { diff, preview, browser, addon: typeof addon === 'boolean' ? addon : diff || preview || browser }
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
  const current = readKinds(saved?.kinds)
  if (current) {
    const previous = readKinds(saved.previous)
    return { settings: { kinds: current, previous: previous && followsActivity(previous) ? previous : undefined } }
  }
  const previousMode = readFollowPreviewMode(project)
  const kinds = readKinds(saved) ?? { diff: previousMode !== 'preview', preview: previousMode !== 'diff', browser: true, addon: true }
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
