import { useEffect, useRef, useState } from 'react'

export function CopyButton({ text, label, className, feedbackMs = 2000, copiedLabel = label }: {
  text: string
  label: string
  className: string
  feedbackMs?: number
  copiedLabel?: string
}) {
  const [copied, setCopied] = useState(false)
  const mounted = useRef(false)
  const pending = useRef(false)
  const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; clearTimeout(reset.current) }
  }, [])

  const copy = async () => {
    if (pending.current) return
    pending.current = true
    try {
      await navigator.clipboard.writeText(text)
      if (mounted.current) {
        setCopied(true)
        clearTimeout(reset.current)
        reset.current = setTimeout(() => setCopied(false), feedbackMs)
      }
    } catch (error) {
      console.warn('[대화] 클립보드 복사 실패', error)
    } finally {
      pending.current = false
    }
  }

  const title = copied ? copiedLabel : label
  return <button type="button" className={`chat-copy ${className}`} title={title} aria-label={title} onClick={() => void copy()}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {copied ? <path d="m5 12 4 4L19 6" /> : <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>}
    </svg>
  </button>
}
