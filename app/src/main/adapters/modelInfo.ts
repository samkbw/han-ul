import { t } from '../../shared/i18n'
// CLI가 준 모델 정보를 앱 형식으로 바꾼다(모델 이름·목록을 코드에 적지 않는다)
import type { ModelInfo } from '../../shared/ipc-types'

const str = (v: unknown): string | undefined => typeof v === 'string' && v.trim() ? v : undefined

/** Claude initialize `models` in CLI order, with the official overflow flag. */
export function claudeModelInfo(raw: unknown): ModelInfo[] {
  if (!Array.isArray(raw)) return []
  return raw.filter(m => str(m?.value)).map((m: any): ModelInfo => ({
    value: m.value, displayName: str(m.displayName) ?? m.value, ...(str(m.description) ? { description: m.description } : {}),
    efforts: m.supportsEffort === false ? [] : (Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e: unknown) => typeof e === 'string') : []),
    ...(typeof m.overflow === 'boolean' ? { overflow: m.overflow } : {}),
    ...(str(m.resolvedModel) ? { resolvedModel: m.resolvedModel } : {})
  }))
}

/** Codex model/list with the official visibility flag. */
export function codexModelInfo(raw: unknown): ModelInfo[] {
  if (!Array.isArray(raw)) return []
  const efforts = (m: any): string[] => (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : [])
    .map((e: any) => typeof e === 'string' ? e : e?.reasoningEffort).filter((e: unknown): e is string => typeof e === 'string')
  const info = raw.filter((m: any) => str(m?.model)).map((m: any): ModelInfo => ({
    value: m.model, displayName: str(m.displayName) ?? m.model, ...(str(m.description) ? { description: m.description } : {}), efforts: efforts(m),
    ...(typeof m.hidden === 'boolean' ? { hidden: m.hidden } : {}),
  }))
  const def = raw.find((m: any) => m?.isDefault && str(m?.model))
  return def ? [{ value: 'default', displayName: t('ai:defaultModel', { model: str(def.displayName) ?? def.model }), efforts: efforts(def) }, ...info] : info
}

/** Union of all models' levels with 'default' first (used to validate stored efforts). */
export function unionEfforts(info: ModelInfo[]): string[] {
  return ['default', ...new Set(info.flatMap(m => m.efforts))]
}
