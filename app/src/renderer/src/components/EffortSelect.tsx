import { t } from '../../../shared/i18n'
// 생각 깊이 선택 칸: 첫 값은 "AI 기본값 따름". 고른 모델이 받는 값만 보인다(CLI가 준 모델별 값).
import type { Provider } from '@shared/ipc-types'
import { effortOptions, modelEfforts } from '../uiLogic'

import { useProviderStatuses } from '../useProviderStatus'

export function EffortSelect({ provider, model, value, onChange, disabled }: { provider: Provider; model?: string; value: string; onChange: (effort: string) => void; disabled?: boolean }) {
  const status = useProviderStatuses().find(s => s.provider === provider)
  const checking = !status || status.checking
  const perModel = model === undefined ? undefined : modelEfforts(status?.models, model)
  const list = checking ? null : perModel ?? status?.efforts ?? ['default']
  const none = !!list && list.filter(e => e !== 'default').length === 0
  return <label className="select-label">Effort <select className="select" aria-label="Effort" title={none ? t('chat:effortUnavailable') : t('chat:effortHint')} value={value} disabled={disabled || checking || !list || none} onChange={e => onChange(e.target.value)}>
    {effortOptions(list ?? [], value).map(o => <option key={o.value} value={o.value}>{checking ? t('ai:checking') : o.label}</option>)}
  </select></label>
}
