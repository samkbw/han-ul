import { t } from '../../../shared/i18n'
// 답을 기다리는 동안의 '생각 중' 줄: AI가 보내 준 생각 내용의 최근 제목·문장을 한 줄로(눌러서 전체 보기).
import { useEffect, useRef, useState } from 'react'
import { PHRASE_MS, phraseAt, thinkingLine } from '../thinking'

export function ThinkingStatus({ thinking, progress }: { thinking?: string; progress?: string }) {
  const [open, setOpen] = useState(false)
  const [phrase, setPhrase] = useState(0)
  const full = useRef<HTMLDivElement>(null)
  const official = progress || thinkingLine(thinking)
  useEffect(() => {
    if (official) return
    const timer = setInterval(() => setPhrase(i => i + 1), PHRASE_MS)
    return () => clearInterval(timer)
  }, [official])
  useEffect(() => { if (open) full.current?.scrollTo({ top: full.current.scrollHeight }) }, [open, thinking])
  const shown = official || phraseAt(phrase)
  return <div className="thinking msg-in" role="status" aria-live="polite" title={shown}>
    <span className="dots"><i /><i /><i /></span>
    <span className="thinking-line muted">{shown}</span>
    {!!thinking?.trim() && <button type="button" className="ghost small thinking-toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? t('common:collapse') : t('chat:viewThinking')}</button>}
    {open && !!thinking?.trim() && <div className="thinking-full" ref={full}>{thinking.trim()}</div>}
  </div>
}
