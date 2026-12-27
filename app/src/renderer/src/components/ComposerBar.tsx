import { t } from '../../../shared/i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Provider } from '@shared/ipc-types'
import { EffortSelect } from './EffortSelect'
import { ModelSelect } from './ModelSelect'
import { holdTitleBar } from '../menuDismiss'

interface ComposerSettings {
  provider: Provider
  model: string
  effort: string
  disabled?: boolean
  onModel: (value: string) => void
  onEffort: (value: string) => void
}

interface ComposerBarProps {
  provider?: Provider
  usage?: ReactNode
  remote?: ReactNode
  settings?: ComposerSettings | false | null
  permission?: ReactNode
  deferredSettings?: boolean
  canEdit?: boolean
  onAttach?: () => void
  onOpenAdd?: () => void
  onMention?: () => void
  commandMenuOpen?: boolean
  onToggleCommands?: () => void
  onDisableIdeContext?: () => void
  active: boolean
  actionDisabled: boolean
  onStop: () => void
}

function ComposerAdd({ provider, onAttach, onMention, onOpen }: {
  provider: Provider; onAttach: () => void; onMention?: () => void; onOpen?: () => void
}) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const closeOutside = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('focusin', closeOutside)
    const release = holdTitleBar()
    return () => {
      release()
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('focusin', closeOutside)
    }
  }, [open])
  const choose = (callback: () => void) => {
    setOpen(false)
    trigger.current?.focus()
    callback()
  }
  const addLabel = provider === 'claude' ? t('chat:add') : t('chat:addContext')
  return <div className="composer-add" ref={menu} onKeyDown={event => {
    if (!open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus()
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const items = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('.composer-add-menu button') ?? [])
      const index = items.indexOf(document.activeElement as HTMLButtonElement)
      const step = event.key === 'ArrowDown' ? 1 : -1
      items[index < 0 && step < 0 ? items.length - 1 : (index + step + items.length) % items.length]?.focus()
    }
  }}>
    <button type="button" className="composer-tool" title={addLabel} aria-label={addLabel} aria-expanded={open} ref={trigger}
      onClick={() => { if (!open) onOpen?.(); setOpen(!open) }}>
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeLinecap="round">
        <path d={provider === 'claude' ? 'M5.5 10h9M10 5.5v9' : 'M3.333 10h13.334M10 3.333v13.334'} strokeWidth={provider === 'claude' ? 1 : 1.75} />
      </svg>
    </button>
    {open && <div className="composer-add-menu" role="group" aria-label={addLabel}>
      <button type="button" title={t('chat:attachHint')} onClick={() => choose(onAttach)}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <path d={provider === 'claude' ? 'M10 13V3.5m-4 4 4-4 4 4M3.5 13v3.5h13V13' : 'm7 11 5-5a2 2 0 0 1 3 3l-6 6a4 4 0 0 1-6-6l6-6m-3 9 5-5'} />
        </svg>
        {t('chat:attachFile')}
      </button>
      {onMention && <button type="button" title={t('chat:mentionHint')} onClick={() => choose(onMention)}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeLinejoin="round">
          <path d="M5 2.5h6.5L15.5 6v11.5H5zM11.5 2.5V6h4M7.5 10h5m-5 3h5" />
        </svg>
        {t('chat:mention')}
      </button>}
    </div>}
  </div>
}

function fitFooter(row: HTMLDivElement, provider?: Provider) {
  const width = row.getBoundingClientRect().width
  const permission = row.querySelector('.composer-permission')
  const modelControls = row.querySelectorAll('.composer-models > .composer-select')
  const setStage = (stage: 0 | 1 | 2) => {
    row.dataset.fitStage = String(stage)
    permission?.toggleAttribute('data-icon-only', provider === 'claude' ? width <= 300 : stage > 0)
    for (const control of modelControls) control.toggleAttribute('data-icon-only', provider === 'codex' && stage === 2)
  }
  setStage(0)

  const style = getComputedStyle(row)
  const available = width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  const gap = parseFloat(style.columnGap)
  const fits = () => {
    const widths = Array.from(row.children, child => child.getBoundingClientRect().width).filter(Boolean)
    return widths.reduce((total, item) => total + item, 0) + Math.max(0, widths.length - 1) * gap <= available
  }

  if (fits()) return
  setStage(1)
  if (!fits()) setStage(2)
}

export function ComposerBar({ provider, usage, remote, settings, permission, deferredSettings, canEdit, onAttach, onOpenAdd, onMention,
  commandMenuOpen, onToggleCommands, onDisableIdeContext, active, actionDisabled, onStop }: ComposerBarProps) {
  const rowRef = useRef<HTMLDivElement>(null)
  const selectedModel = settings ? settings.model : undefined
  const selectedEffort = settings ? settings.effort : undefined

  useLayoutEffect(() => {
    const row = rowRef.current!
    const fit = () => fitFooter(row, provider)
    const deferredTitles = new Map<HTMLElement, { original: string | null; shown: string }>()
    const updateTitles = () => {
      if (!deferredSettings) return
      // 선택 컴포넌트가 비동기로 받은 설명도 유지한다.
      for (const control of row.querySelectorAll<HTMLElement>('.composer-models :is(select, .model-trigger)')) {
        if (control.title === deferredTitles.get(control)?.shown) continue
        const shown = [control.title, t('chat:deferredTitle')].filter(Boolean).join(' · ')
        deferredTitles.set(control, { original: control.getAttribute('title'), shown })
        control.title = shown
      }
    }
    const resize = new ResizeObserver(fit)
    resize.observe(row)
    const changes = new MutationObserver(records => {
      updateTitles()
      if (records.some(record => record.attributeName !== 'title')) fit()
    })
    changes.observe(row, {
      subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['class', 'selected', 'title'],
    })
    updateTitles()
    return () => {
      resize.disconnect()
      changes.disconnect()
      for (const [select, { original, shown }] of deferredTitles) {
        if (select.title !== shown) continue
        if (original === null) select.removeAttribute('title')
        else select.title = original
      }
    }
  }, [provider, deferredSettings])

  useLayoutEffect(() => {
    fitFooter(rowRef.current!, provider)
  }, [provider, selectedModel, selectedEffort])

  const usageControl = usage && <span className="composer-usage">{usage}</span>
  const modelControls = settings && <span className="composer-models">
    <span className="composer-select"><span className="composer-icon" aria-hidden="true">◇</span>
      <ModelSelect provider={settings.provider} value={settings.model} onChange={settings.onModel} disabled={settings.disabled} />
    </span>
    <span className="composer-select"><span className="composer-icon" aria-hidden="true">ϟ</span>
      <EffortSelect provider={settings.provider} model={settings.model} value={settings.effort} onChange={settings.onEffort} disabled={settings.disabled} />
    </span>
  </span>
  const permissionControl = permission && <span className="composer-permission composer-select">
    <span className="composer-icon" aria-hidden="true">⛨</span>{permission}
  </span>
  const action = active ? t('chat:stop') : t('chat:send')

  return <div className="composer-row composer-bar" data-provider={provider} ref={rowRef}>
    {provider && canEdit && onAttach && <ComposerAdd key={provider} provider={provider} onAttach={onAttach} onMention={onMention} onOpen={onOpenAdd} />}
    {provider === 'claude' ? <>
      {canEdit && onToggleCommands && <button type="button" className="composer-tool" title={t('chat:commandList')} aria-label={t('chat:commandList')}
        aria-expanded={commandMenuOpen} aria-controls="command-palette-list" onClick={onToggleCommands}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeLinecap="round">
          <rect x="5" y="5" width="10" height="10" rx="1" /><path d="m8.5 13 3-6" />
        </svg>
      </button>}
      {usageControl}
      {remote}
      {modelControls}
      {permissionControl}
    </> : <>
      {/* 왼쪽: 첨부·권한·IDE 컨텍스트. 오른쪽: 사용량·모델·전송. */}
      {permissionControl}
      {remote}
      {usageControl}
      {modelControls}
      {onDisableIdeContext && <button type="button" className="composer-ide" aria-label={t('chat:disableIde')}
        title={t('chat:ideHint')} onClick={onDisableIdeContext}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="3.5" width="15" height="13" rx="2" /><path d="m8 8-2 2 2 2m4-4 2 2-2 2" />
        </svg>
        <span>{t('chat:ideContext')}</span>
      </button>}
    </>}
    <button type={active ? 'button' : 'submit'} className={active ? 'send stop' : 'send primary'}
      title={action} aria-label={action} disabled={actionDisabled} onClick={active ? onStop : undefined}>
      <span aria-hidden="true">{active ? '■' : '↑'}</span>
    </button>
  </div>
}
