// 설정 → 일반 → 글꼴: 화면 글꼴·코드 글꼴은 PC에 설치된 글꼴(Chromium queryLocalFonts)에서 고르고, 글자 크기를 정한다.
// 바꾸면 바로 저장하고, 본체가 모든 창에 알려 preload가 <html>에 적용한다.
import { useEffect, useState } from 'react'
import { FONT_SIZE_DEFAULT, FONT_SIZE_MAX, FONT_SIZE_MIN, type FontSettings as Fonts } from '@shared/fonts'
import { api, errText } from '../api'
import { loadLocalFontFamilies } from './localFonts'

export function FontSettings({ onError }: { onError: (message: string) => void }) {
  const [fonts, setFonts] = useState<Fonts>({})
  const [families, setFamilies] = useState<string[]>()
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    void api.invoke('settings.fonts').then(setFonts).catch(e => onError(errText(e)))
    const off = api.onSettingsChanged(change => {
      if (change === 'fonts') void api.invoke('settings.fonts').then(setFonts).catch(e => console.error(`[글꼴] 다시 읽기 오류: ${errText(e)}`))
    })
    return off
  }, [onError])
  // 글꼴 목록은 처음 고를 때(사용자 동작 안에서) 읽는다
  const loadFamilies = () => {
    if (families || loading) return
    setLoading(true)
    void loadLocalFontFamilies().then(setFamilies).catch(e => onError(`글꼴 목록을 읽지 못했습니다: ${errText(e)}`)).finally(() => setLoading(false))
  }
  const save = (next: Fonts) => {
    const before = fonts
    setFonts(next)
    void api.invoke('settings.fonts', next).then(setFonts).catch(e => { setFonts(before); onError(errText(e)) })
  }
  const pick = (key: 'ui' | 'mono', label: string, defaultName: string) => {
    const value = fonts[key] ?? ''
    const list = families ?? []
    return <label className="field"><span>{label}</span>
      <span className="field-row">
        <select aria-label={label} value={value} onPointerDown={loadFamilies} onFocus={loadFamilies} onKeyDown={loadFamilies}
          onChange={e => save({ ...fonts, [key]: e.target.value || undefined })}>
          <option value="">기본값({defaultName})</option>
          {value && !list.includes(value) && <option value={value}>{value}</option>}
          {loading && <option disabled>글꼴 불러오는 중…</option>}
          {list.map(name => <option key={name} value={name} style={{ fontFamily: `"${name}"` }}>{name}</option>)}
        </select>
        <button className="small" disabled={!fonts[key]} onClick={() => save({ ...fonts, [key]: undefined })}>기본값으로</button>
      </span></label>
  }
  const sizeField = (key: 'chatSize' | 'codeSize', label: string, note: string) => {
    const size = fonts[key] ?? FONT_SIZE_DEFAULT
    return <label className="field"><span>{label}</span>
      <span className="field-row">
        <select aria-label={label} value={size} onChange={e => save({ ...fonts, [key]: Number(e.target.value) })}>
          {Array.from({ length: FONT_SIZE_MAX - FONT_SIZE_MIN + 1 }, (_, i) => FONT_SIZE_MIN + i).map(n =>
            <option key={n} value={n}>{n}px{n === FONT_SIZE_DEFAULT ? ' (기본)' : ''}</option>)}
        </select>
        <button className="small" disabled={size === FONT_SIZE_DEFAULT} onClick={() => save({ ...fonts, [key]: undefined })}>기본값으로</button>
      </span>
      <p className="muted">{note}</p></label>
  }
  return <>
    {pick('ui', '화면 글꼴', 'Pretendard')}
    {pick('mono', '코드 글꼴', 'Cascadia Mono')}
    {sizeField('chatSize', '대화 글꼴 크기', '대화 내용의 글자 크기입니다. 화면 전체 크기는 위 화면 칸의 확대/축소(Ctrl + / Ctrl -)로 바꿉니다.')}
    {sizeField('codeSize', '코드 글꼴 크기', '편집기·비교·터미널의 글자 크기입니다. PC에 설치한 글꼴은 위 목록에 자동으로 나오고, 바꾸면 모든 창에 바로 적용됩니다.')}
  </>
}
