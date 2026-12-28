// 대화 안 확인 카드: AI가 만든 애드온 초안을 사용자가 저장하거나 취소한다.
import { t } from '../../../shared/i18n'
import { useCallback, useContext, useState } from 'react'
import { api, errText } from '../api'
import { Card } from './Card'
import { Fields } from './Details'
import type { AddonManifest } from '@shared/addons'
import { addonRunsScripts, addonUseLines } from '@shared/addons'
import { addonKindLabel, addonRequest, SavedAddonPage, useAddonData } from './requests'
import './addons.css'

export function AddonConfirmations({ conversationId }: { conversationId: string }) {
  const showPage = useContext(SavedAddonPage)
  const read = useCallback(() => api.invoke('addons.proposals', conversationId), [conversationId])
  const { data: items = [], error } = useAddonData(read)
  const [busy, setBusy] = useState(false)
  const [decisionError, setDecisionError] = useState('')

  const [changes, setChanges] = useState<Record<string, Partial<AddonManifest>>>({})
  const [position, setPosition] = useState(0)
  const index = Math.min(position, Math.max(0, items.length - 1))
  if (position !== index) setPosition(index)

  function decide(save: boolean) {
    setBusy(true)
    setDecisionError('')
    void addonRequest(save ? '초안 저장' : '초안 취소', () => api.invoke('addons.decide', conversationId, item.id, save, editing && item))
      .then(page => { if (page) showPage?.(page) })
      .catch(e => setDecisionError(errText(e))).finally(() => setBusy(false))
  }

  const alert = (decisionError || error) && <p className="error-text" role="alert">{decisionError || error}</p>
  if (!items.length) return alert || null

  const original = items[index]
  const editing = changes[original.id]
  const item = { ...original, ...editing }
  const uses = addonUseLines(item)
  return <section className="addon-proposal addon-confirm" aria-label={t('workspace:confirmAddon')}>
    <header>
      <strong>{t('workspace:confirmAddon')}</strong>
      {items.length > 1 && <div className="addon-actions">
        <span aria-live="polite">{index + 1}/{items.length}</span>
        <button className="small" aria-label={t('workspace:addonPreviousDraft')} disabled={busy || index === 0} onClick={() => setPosition(index - 1)}>‹</button>
        <button className="small" aria-label={t('workspace:addonNextDraft')} disabled={busy || index === items.length - 1} onClick={() => setPosition(index + 1)}>›</button>
      </div>}
    </header>
    <div className="addon-confirm-body" key={item.id}>
      <div className="addons-grid"><div style={{ gridColumn: 'span '+(item.card?.columns ?? 2) }}><Card item={item} /></div></div>
      <small className="muted">{item.addonId ? t('workspace:addonEdit') : t('workspace:addonNew')} · {item.skill ? t('workspace:officialSkill') : addonKindLabel(item.kind)}</small>
      <dl>
        <div><dt>{t('workspace:name')}</dt><dd>{item.name}</dd></div>
        {!editing && (['description', 'usage', 'caution'] as const).map(key =>
          key === 'caution' && !item[key]?.trim() ? null : <div key={key}>
            <dt>{key === 'usage' ? t('workspace:addonHowTo') : t(`workspace:addon_${key}` as const)}</dt>
            <dd>{item[key] || t('workspace:addon_missing')}</dd>
          </div>)}
      </dl>
      {editing && <Fields item={item} change={patch => setChanges({ ...changes, [item.id]: { ...editing, ...patch } })} />}
      {(item.kind === 'script' ? [item.entry!] : item.kind === 'page' ? item.uses.scripts : []).map(file =>
        <p key={file}>{file} · {item.testing?.includes(file) ? <>{t('workspace:addon_testing')} <button className="small" onClick={() =>
          void api.invoke('addons.stop', item.id).catch(e => setDecisionError(errText(e)))}>{t('workspace:addonStop')}</button></> : item.tests?.[file] === undefined ? t('workspace:addon_untested') : item.tests[file] ? t('workspace:addon_pass') : t('workspace:addon_fail')}</p>)}
      {item.content && <p className="addon-content">{item.content}</p>}
      {item.files.length > 0 && <p className="muted">{t('workspace:addonFiles', { files: item.files.map(file => file.path).join(', ') })}</p>}
      {uses.length > 0 && <p className="muted">{uses.join(' · ')}</p>}
      {addonRunsScripts(item) && <p>{t('main:addonAllowScript')}</p>}
      {alert}
    </div>
    <div className="addon-actions">
      {!editing && <button className="small addon-edit-description" disabled={busy} onClick={() => setChanges({ ...changes, [item.id]: {} })}>{t('workspace:addonEditDescription')}</button>}
      <button className="small" disabled={busy} onClick={() => decide(false)}>{t('common:cancel')}</button>
      <button className="small primary" disabled={busy} onClick={() => decide(true)}>{t('common:save')}</button>
    </div>
  </section>
}
