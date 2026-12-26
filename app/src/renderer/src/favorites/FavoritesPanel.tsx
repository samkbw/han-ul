import { useState } from 'react'
import { FAVORITE_FORMS, FAVORITE_TITLE_LIMIT, isFavoriteForm, type Favorite } from '../../../shared/favorites'
import { api, errText } from '../api'
import { favoriteRequest } from './requests'
import './favorites.css'

export function FavoritesPanel({ items, onClose, onRun }: {
  items: Favorite[]; onClose?: () => void; onRun: (item: Favorite) => void
}) {
  const [editing, setEditing] = useState<{ item: Favorite; title: string }>()
  const [removing, setRemoving] = useState<Favorite>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function change(label: string, work: () => Promise<void>) {
    setError('')
    setBusy(true)
    void favoriteRequest(label, work).then(() => { setEditing(undefined); setRemoving(undefined) })
      .catch(e => setError(errText(e))).finally(() => setBusy(false))
  }

  return <section className="schedule-panel favorites-panel" aria-label="즐겨찾기 목록">
    <header><strong>⭐ 즐겨찾기</strong>{onClose && <button className="small" aria-label="즐겨찾기 접기" onClick={onClose}>×</button>}</header>
    {items.length ? <div className="favorites-grid">{items.map(item => isFavoriteForm(item.form) ? <div key={item.id} className="favorite-card">
      <button className="favorite-run" aria-label={`${item.title} 실행`} title={`${item.title} · ${FAVORITE_FORMS[item.form].label}`} onClick={() => onRun(item)}>
        <span aria-hidden="true">{FAVORITE_FORMS[item.form].icon}</span><span>{item.title}</span>
      </button>
      <div className="favorite-actions">
        <button className="small" aria-label={`${item.title} 이름 바꾸기`} disabled={busy} onClick={() => {
          setEditing({ item, title: item.title }); setRemoving(undefined); setError('')
        }}>이름 바꾸기</button>
        <button className="small" aria-label={`${item.title} 삭제`} disabled={busy} onClick={() => {
          setRemoving(item); setEditing(undefined); setError('')
        }}>삭제</button>
      </div>
    </div> : <div key={item.id} className="favorite-card">
      <div>{item.title}</div>
      <small className="muted">지원이 종료된 형태</small>
    </div>)}</div> : <p className="muted">아직 즐겨찾기가 없습니다.<br />잘 끝난 대화에서 ☆ 즐겨찾기에 추가를 눌러 보세요.</p>}
    {editing && <form className="favorite-card favorite-edit" onSubmit={e => {
      e.preventDefault()
      change('이름 바꾸기', () => api.invoke('favorites.rename', editing.item.id, editing.title))
    }}>
      <label>이름 <input autoFocus value={editing.title} maxLength={FAVORITE_TITLE_LIMIT} onChange={e => setEditing({ ...editing, title: e.target.value })} /></label>
      <div className="favorite-actions"><button type="button" className="small" disabled={busy} onClick={() => setEditing(undefined)}>취소</button>
        <button className="small primary" disabled={busy || !editing.title.trim()}>저장</button></div>
    </form>}
    {removing && <div className="favorite-card favorite-edit">
      <span>{removing.title} 즐겨찾기를 삭제할까요?</span>
      <div className="favorite-actions"><button className="small" disabled={busy} onClick={() => setRemoving(undefined)}>취소</button>
        <button className="small" disabled={busy} onClick={() => change('삭제', () => api.invoke('favorites.remove', removing.id))}>삭제</button></div>
    </div>}
    {error && <p className="error-text" role="alert">{error}</p>}
  </section>
}
