import { t } from '../../../shared/i18n'
import { Trans } from 'react-i18next'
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

  return <section className="schedule-panel favorites-panel" aria-label={t('workspace:favoritesList')}>
    <header><strong>{t('workspace:favoritesTitle')}</strong>{onClose && <button className="small" aria-label={t('workspace:collapseFavorites')} onClick={onClose}>×</button>}</header>
    {items.length ? <div className="favorites-grid">{items.map(item => isFavoriteForm(item.form) ? <div key={item.id} className="favorite-card">
      <button className="favorite-run" aria-label={t('workspace:runFavorite', { title: item.title })} title={`${item.title} · ${FAVORITE_FORMS[item.form].label}`} onClick={() => onRun(item)}>
        <span aria-hidden="true">{FAVORITE_FORMS[item.form].icon}</span><span>{item.title}</span>
      </button>
      <div className="favorite-actions">
        <button className="small" aria-label={t('workspace:renameFavorite', { title: item.title })} disabled={busy} onClick={() => {
          setEditing({ item, title: item.title }); setRemoving(undefined); setError('')
        }}>{t('workspace:rename')}</button>
        <button className="small" aria-label={t('workspace:deleteFavorite', { title: item.title })} disabled={busy} onClick={() => {
          setRemoving(item); setEditing(undefined); setError('')
        }}>{t('common:delete')}</button>
      </div>
    </div> : <div key={item.id} className="favorite-card">
      <div>{item.title}</div>
      <small className="muted">{t('workspace:unsupportedFavorite')}</small>
    </div>)}</div> : <p className="muted"><Trans ns="workspace" i18nKey="noFavorites" components={{ br: <br /> }} /></p>}
    {editing && <form className="favorite-card favorite-edit" onSubmit={e => {
      e.preventDefault()
      change('이름 바꾸기', () => api.invoke('favorites.rename', editing.item.id, editing.title))
    }}>
      <label>{t('workspace:name')} <input autoFocus value={editing.title} maxLength={FAVORITE_TITLE_LIMIT} onChange={e => setEditing({ ...editing, title: e.target.value })} /></label>
      <div className="favorite-actions"><button type="button" className="small" disabled={busy} onClick={() => setEditing(undefined)}>{t('common:cancel')}</button>
        <button className="small primary" disabled={busy || !editing.title.trim()}>{t('common:save')}</button></div>
    </form>}
    {removing && <div className="favorite-card favorite-edit">
      <span>{t('workspace:confirmRemoveFavorite', { title: removing.title })}</span>
      <div className="favorite-actions"><button className="small" disabled={busy} onClick={() => setRemoving(undefined)}>{t('common:cancel')}</button>
        <button className="small" disabled={busy} onClick={() => change('삭제', () => api.invoke('favorites.remove', removing.id))}>{t('common:delete')}</button></div>
    </div>}
    {error && <p className="error-text" role="alert">{error}</p>}
  </section>
}
