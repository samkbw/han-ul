import { useCallback, useState } from 'react'
import { FAVORITE_FORMS } from '@shared/favorites'
import { api, errText } from '../api'
import { favoriteRequest, useFavoriteItems } from './requests'
import './favorites.css'

export function FavoriteConfirmations({ conversationId }: { conversationId: string }) {
  const read = useCallback(() => api.invoke('favorites.proposals', conversationId), [conversationId])
  const { items, error } = useFavoriteItems(read)
  const [busy, setBusy] = useState(false)
  const [decisionError, setDecisionError] = useState('')

  function decide(id: string, save: boolean) {
    setBusy(true)
    setDecisionError('')
    void favoriteRequest(save ? '초안 저장' : '초안 취소', () => api.invoke('favorites.decide', conversationId, id, save))
      .catch(e => setDecisionError(errText(e))).finally(() => setBusy(false))
  }

  if (!items.length && !error && !decisionError) return null
  return <div className="favorite-proposals" aria-label="즐겨찾기 저장 확인" aria-live="polite">
    {items.map(item => <section key={item.id} className="favorite-proposal">
      <strong>{FAVORITE_FORMS[item.form].icon} {item.title}</strong>
      <small className="muted">{item.skill ? '공식 스킬' : FAVORITE_FORMS[item.form].label}</small>
      <p className="favorite-content">{item.content}</p>
      <div className="favorite-actions">
        <button className="small" disabled={busy} onClick={() => decide(item.id, false)}>취소</button>
        <button className="small primary" disabled={busy} onClick={() => decide(item.id, true)}>저장</button>
      </div>
    </section>)}
    {(decisionError || error) && <p className="error-text" role="alert">{decisionError || error}</p>}
  </div>
}
