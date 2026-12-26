// 코드 글꼴·글자 크기(설정 → 글꼴)를 편집기·터미널에 넘긴다. 다른 창에서 바꾸면 settings.changed 'fonts'로 다시 읽는다
import { useEffect, useState } from 'react'
import { codeFont } from '@shared/fonts'
import { api, errText } from '../api'

export type CodeFont = ReturnType<typeof codeFont>
const EVENT = 'hanul.codeFont'
let current: CodeFont = codeFont({})
let started = false

async function reload(): Promise<void> {
  const t0 = performance.now()
  try {
    current = codeFont(await api.invoke('settings.fonts'))
    window.dispatchEvent(new CustomEvent(EVENT, { detail: current }))
    console.info(`[글꼴] 코드 글꼴 ${current.size}px 읽음 ${Math.round(performance.now() - t0)}ms`)
  } catch (e) { console.error(`[글꼴] 코드 글꼴 읽기 오류: ${errText(e)}`) }
}
const ensure = () => {
  if (started) return
  started = true
  void reload()
  api.onSettingsChanged(change => { if (change === 'fonts') void reload() })
}

export const currentCodeFont = (): CodeFont => { ensure(); return current }

/** React 밖(xterm)에서 코드 글꼴 바뀜을 듣는다. 돌려준 함수로 해제 */
export function onCodeFontChange(fn: (font: CodeFont) => void): () => void {
  ensure()
  const handler = (e: Event) => fn((e as CustomEvent<CodeFont>).detail)
  window.addEventListener(EVENT, handler)
  return () => window.removeEventListener(EVENT, handler)
}

export function useCodeFont(): CodeFont {
  const [font, setFont] = useState(currentCodeFont)
  useEffect(() => { setFont(current); return onCodeFontChange(setFont) }, [])
  return font
}
