// 설정 → 일반 → 화면: 확대/축소, 테마(시스템 따르기·고대비), 간격(조밀·기본·여유), 움직임 줄이기.
// 바꾸면 본체가 바로 저장하고 모든 창에 알린다.
import { t } from '../../../shared/i18n'
import { formatNumber } from '../../../shared/i18n/format'
import { useEffect, useState } from 'react'
import { isDarkTheme, type ThemeName } from '@shared/ipc-types'
import { zoomPercent, type DisplayPrefs, type Density, type ReduceMotion, type ThemeConfig, type ZoomAction } from '@shared/display'
import { api, errText } from '../api'
import { THEME_OPTIONS, useTheme } from '../theme'

const DENSITY_OPTIONS: { value: Density; label: string }[] = [
  { value: 'compact', get label() { return t('settings:compact') } }, { value: 'default', get label() { return t('settings:defaultDensity') } }, { value: 'comfortable', get label() { return t('settings:comfortable') } },
]
const MOTION_OPTIONS: { value: ReduceMotion; label: string }[] = [
  { value: 'auto', get label() { return t('settings:motionAuto') } }, { value: 'on', get label() { return t('settings:on') } }, { value: 'off', get label() { return t('settings:off') } },
]

export function DisplaySettings({ onError }: { onError: (message: string) => void }) {
  const [theme, changeTheme] = useTheme()
  const [config, setConfig] = useState<ThemeConfig>()
  const [zoom, setZoom] = useState(0)
  const [display, setDisplay] = useState<DisplayPrefs>()
  useEffect(() => {
    const load = () => Promise.all([api.invoke('settings.themeConfig'), api.invoke('settings.zoom'), api.invoke('settings.display')])
      .then(([c, z, d]) => { setConfig(c); setZoom(z); setDisplay(d) }).catch(e => onError(errText(e)))
    void load()
    return api.onSettingsChanged(change => {
      if (change === 'theme') void api.invoke('settings.themeConfig').then(setConfig).catch(e => console.error(`[화면] 테마 설정 다시 읽기 오류: ${errText(e)}`))
      if (change === 'zoom') void api.invoke('settings.zoom').then(setZoom).catch(e => console.error(`[화면] 배율 다시 읽기 오류: ${errText(e)}`))
      if (change === 'display') void api.invoke('settings.display').then(setDisplay).catch(e => console.error(`[화면] 간격 다시 읽기 오류: ${errText(e)}`))
    })
  }, [onError])
  const zoomBy = (action: ZoomAction) => void api.invoke('settings.zoom', action).then(setZoom).catch(e => onError(errText(e)))
  const saveConfig = (next: ThemeConfig) => { setConfig(next); void api.invoke('settings.themeConfig', next).then(setConfig).catch(e => onError(errText(e))) }
  const saveDisplay = (next: DisplayPrefs) => { setDisplay(next); void api.invoke('settings.display', next).then(setDisplay).catch(e => onError(errText(e))) }
  const themeSelect = (label: string, key: 'lightTheme' | 'darkTheme', dark: boolean) => config && <label className="field"><span>{label}</span>
    <select aria-label={label} value={config[key]} onChange={e => saveConfig({ ...config, [key]: e.target.value as ThemeName })}>
      {THEME_OPTIONS.filter(o => isDarkTheme(o.value) === dark).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select></label>
  return <>
    <div className="field"><span>{t('settings:zoom')}</span>
      <p className="card-row">
        <button className="small" aria-label={t('settings:zoomOut')} onClick={() => zoomBy('out')}>−</button>
        <span aria-live="polite">{formatNumber(zoomPercent(zoom))}%</span>
        <button className="small" aria-label={t('settings:zoomIn')} onClick={() => zoomBy('in')}>+</button>
        <button className="small" disabled={zoom === 0} onClick={() => zoomBy('reset')}>{t('settings:actualSize')}</button>
      </p><p className="muted">{t('settings:zoomHint')}</p></div>
    {config && <div className="field">
      <label className="switch"><input type="checkbox" role="switch" checked={config.followSystem} onChange={e => saveConfig({ ...config, followSystem: e.target.checked })} /><span className="switch-track" />{t('settings:followSystem')}</label>
      <p className="muted">{t('settings:followSystemHint')}</p></div>}
    {config?.followSystem ? <>{themeSelect(t('settings:lightTheme'), 'lightTheme', false)}{themeSelect(t('settings:darkTheme'), 'darkTheme', true)}</>
      : <div className="field"><span>{t('settings:theme')}</span>
        <div className="segmented wide" role="radiogroup" aria-label={t('settings:theme')}>
          {THEME_OPTIONS.map(o => <button key={o.value} role="radio" aria-checked={config?.theme === o.value} className={config?.theme === o.value ? 'on' : ''} onClick={() => void changeTheme(o.value).catch(err => onError(errText(err)))}>{o.label}</button>)}
        </div>{config && theme !== config.theme && <p className="muted">{t('settings:contrastActive', { theme: THEME_OPTIONS.find(o => o.value === theme)?.label ?? '' })}</p>}</div>}
    {config && <div className="field">
      <label className="switch"><input type="checkbox" role="switch" checked={config.followHighContrast} onChange={e => saveConfig({ ...config, followHighContrast: e.target.checked })} /><span className="switch-track" />{t('settings:followContrast')}</label>
      <p className="muted">{t('settings:followContrastHint')}</p></div>}
    {display && <div className="field"><span>{t('settings:density')}</span>
      <div className="segmented wide" role="radiogroup" aria-label={t('settings:density')}>
        {DENSITY_OPTIONS.map(o => <button key={o.value} role="radio" aria-checked={display.density === o.value} className={display.density === o.value ? 'on' : ''} onClick={() => saveDisplay({ ...display, density: o.value })}>{o.label}</button>)}
      </div><p className="muted">{t('settings:densityHint')}</p></div>}
    {display && <label className="field"><span>{t('settings:reduceMotion')}</span>
      <select aria-label={t('settings:reduceMotion')} value={display.reduceMotion} onChange={e => saveDisplay({ ...display, reduceMotion: e.target.value as ReduceMotion })}>
        {MOTION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select><p className="muted">{t('settings:reduceMotionHint')}</p></label>}
  </>
}
