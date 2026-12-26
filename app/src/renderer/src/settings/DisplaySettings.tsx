// 설정 → 일반 → 화면: 확대/축소, 테마(시스템 따르기·고대비), 간격(조밀·기본·여유), 움직임 줄이기.
// 바꾸면 본체가 바로 저장하고 모든 창에 알린다.
import { useEffect, useState } from 'react'
import { isDarkTheme, type ThemeName } from '@shared/ipc-types'
import { zoomPercent, type DisplayPrefs, type Density, type ReduceMotion, type ThemeConfig, type ZoomAction } from '@shared/display'
import { api, errText } from '../api'
import { THEME_OPTIONS, useTheme } from '../theme'

const DENSITY_OPTIONS: { value: Density; label: string }[] = [
  { value: 'compact', label: '좁게' }, { value: 'default', label: '기본' }, { value: 'comfortable', label: '넓게' },
]
const MOTION_OPTIONS: { value: ReduceMotion; label: string }[] = [
  { value: 'auto', label: 'Windows 설정 따름' }, { value: 'on', label: '켬' }, { value: 'off', label: '끔' },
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
    <div className="field"><span>확대/축소</span>
      <p className="card-row">
        <button className="small" aria-label="축소" onClick={() => zoomBy('out')}>−</button>
        <span aria-live="polite">{zoomPercent(zoom)}%</span>
        <button className="small" aria-label="확대" onClick={() => zoomBy('in')}>+</button>
        <button className="small" disabled={zoom === 0} onClick={() => zoomBy('reset')}>원래 크기</button>
      </p><p className="muted">Ctrl + / Ctrl - / Ctrl 0으로도 바꿉니다. 모든 창에 적용되고 다음 실행에도 유지됩니다.</p></div>
    {config && <label className="field"><span>시스템 설정 따르기</span>
      <input type="checkbox" aria-label="시스템 설정 따르기" checked={config.followSystem} onChange={e => saveConfig({ ...config, followSystem: e.target.checked })} />
      <p className="muted">켜면 Windows의 밝은 모드와 어두운 모드에 따라 아래에서 고른 테마를 씁니다.</p></label>}
    {config?.followSystem ? <>{themeSelect('밝은 모드 테마', 'lightTheme', false)}{themeSelect('어두운 모드 테마', 'darkTheme', true)}</>
      : <div className="field"><span>테마</span>
        <div className="segmented wide" role="radiogroup" aria-label="테마">
          {THEME_OPTIONS.map(o => <button key={o.value} role="radio" aria-checked={config?.theme === o.value} className={config?.theme === o.value ? 'on' : ''} onClick={() => void changeTheme(o.value).catch(err => onError(errText(err)))}>{o.label}</button>)}
        </div>{config && theme !== config.theme && <p className="muted">Windows 대비 테마가 켜져 있어 지금은 {THEME_OPTIONS.find(o => o.value === theme)?.label} 테마를 씁니다. 고른 테마는 Windows 대비 테마를 끄면 적용됩니다.</p>}</div>}
    {config && <label className="field"><span>Windows 대비 테마 사용</span>
      <input type="checkbox" aria-label="Windows 대비 테마 사용" checked={config.followHighContrast} onChange={e => saveConfig({ ...config, followHighContrast: e.target.checked })} />
      <p className="muted">Windows 대비 테마가 켜져 있으면 한울에도 대비 테마를 적용합니다.</p></label>}
    {display && <div className="field"><span>표시 간격</span>
      <div className="segmented wide" role="radiogroup" aria-label="표시 간격">
        {DENSITY_OPTIONS.map(o => <button key={o.value} role="radio" aria-checked={display.density === o.value} className={display.density === o.value ? 'on' : ''} onClick={() => saveDisplay({ ...display, density: o.value })}>{o.label}</button>)}
      </div><p className="muted">대화와 목록의 줄 간격입니다.</p></div>}
    {display && <label className="field"><span>애니메이션 줄이기</span>
      <select aria-label="애니메이션 줄이기" value={display.reduceMotion} onChange={e => saveDisplay({ ...display, reduceMotion: e.target.value as ReduceMotion })}>
        {MOTION_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select><p className="muted">화면 전환과 펼치기 애니메이션을 끕니다.</p></label>}
  </>
}
