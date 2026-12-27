import { t } from '../../../shared/i18n'
// 계정이 쓸 수 있는 모델만 보여 주는 선택 칸: CLI가 준 목록 그대로(기본 묶음 + "더 보기")
import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { ModelInfo, Provider } from '@shared/ipc-types'

import { useProviderStatuses } from '../useProviderStatus'
import { modelOptions } from '../uiLogic'

export const modelLabel = (model: string): string => model === 'default' ? t('chat:defaultModel') : model

export function ModelSelect({ provider, value, onChange, disabled }: {
  provider: Provider; value: string; onChange: (model: string) => void; disabled?: boolean
}) {
  const status = useProviderStatuses().find(s => s.provider === provider)
  const menu = useId()
  const menuRef = useRef<HTMLSpanElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const checking = !status || status.checking
  const list = checking ? null : status?.models ?? { models: [] }
  const { shown, folded, current } = modelOptions(list ?? undefined, value)
  useLayoutEffect(() => {
    const popup = menuRef.current
    const more = moreRef.current
    if (!expanded || !popup || !more) return
    const previousRow = more.previousElementSibling
    const firstVisibleRow = previousRow && popup.clientHeight > 5 * previousRow.clientHeight ? previousRow : more
    popup.scrollTop += firstVisibleRow.getBoundingClientRect().top
      - popup.getBoundingClientRect().top - popup.clientTop
  }, [expanded])
  const selection = checking ? t('ai:checking') : current?.displayName ?? modelLabel(value)
  const option = (model: ModelInfo) => <button key={model.value} type="button" title={model.description}
    aria-current={model === current ? 'true' : undefined} popoverTarget={menu} popoverTargetAction="hide"
    disabled={disabled || checking} onClick={() => { if (model !== current) onChange(model.value) }}>{model.displayName}</button>

  return <span className="model-select">
    <span className="select-label">{t('chat:modelPrefix')} <button type="button" className="model-trigger" aria-label={t('chat:modelSelection', { model: selection })}
      title={current?.description} disabled={disabled || checking || shown.length === 0}
      value={current?.value ?? value} popoverTarget={menu}>{selection}</button></span>
    <span id={menu} ref={menuRef} popover="auto" className="model-menu" role="group" aria-label={t('chat:modelList')}
      onToggle={event => { if (!event.currentTarget.matches(':popover-open')) setExpanded(false) }}>
      {shown.map(option)}
      {folded.length > 0 && <button ref={moreRef} type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {t('chat:showMore')} <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
      </button>}
      {expanded && folded.map(option)}
    </span>
    {list?.note && <span className="muted"> {list.note}</span>}
  </span>
}
