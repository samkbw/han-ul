import { t } from '../../../shared/i18n'
import { addonUseLines, type Addon, type AddonManifest } from '@shared/addons'
import { Card } from './Card'

export function Fields({ item, change }: { item: AddonManifest; change: (patch: Partial<AddonManifest>) => void }) {
  return <>{(['description','usage','caution'] as const).map(key => <label key={key}>{t(`workspace:addon_${key}` as const)}
    <textarea placeholder={t('workspace:addon_missing')} value={item[key] ?? ''} onChange={e => change({ [key]: e.target.value || (key === 'description' ? '' : undefined) })} />
  </label>)}</>
}

export function Details({ item, style, change }: { item: Addon; style: boolean; change: (a: Addon) => void }) {
  const card = item.card ?? { columns: 2, css: '' }
  return <>
    <strong>{item.name}</strong>
    {style ? <>
      <div className="addons-grid"><div style={{ gridColumn: 'span '+card.columns }}><Card item={item} /></div></div>
      <label>{t('workspace:addon_columns')}<select value={card.columns} onChange={e => change({ ...item, card: { ...card, columns: Number(e.target.value) as typeof card.columns } })}>
        {[1,2,3,4].map(n => <option key={n}>{n}</option>)}</select></label>
      <label>{t('workspace:addon_height')}<input type="number" min={40} max={240} value={card.height ?? 52}
        onChange={e => change({ ...item, card: { ...card, height: e.target.valueAsNumber } })} /></label>
      <label>CSS<textarea rows={8} placeholder=".card { }" value={card.css} onChange={e => change({ ...item, card: { ...card, css: e.target.value } })} /></label>
      <button className="small" onClick={() => change({ ...item, card: undefined })}>{t('workspace:addon_reset')}</button>
    </> : <>
      <p>{t('workspace:addon_request')} · {item.request || t('workspace:addon_missing')}</p>
      <Fields item={item} change={patch => change({ ...item, ...patch })} />
      <p>{addonUseLines(item).join(' · ') || t('main:addonUsesNothing')}</p>
      {t('workspace:addon_created')} {new Date(item.createdAt).toLocaleString()}<br/>
      {t('workspace:addon_updated')} {new Date(item.updatedAt ?? item.createdAt).toLocaleString()}
    </>}
  </>
}
