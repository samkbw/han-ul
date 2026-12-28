import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '../../../shared/i18n'
import type { BackgroundOutput } from '@shared/ipc-types'
import { api } from '../api'

export function BackgroundOutputView({ conversationId, taskId }: { conversationId: string; taskId: string }) {
  const [output, setOutput] = useState<BackgroundOutput>()
  const box = useRef<HTMLPreElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    let closed = false
    let timer: ReturnType<typeof setTimeout>
    async function read(opening = false) {
      const next = await api.invoke('chat.backgroundOutput', conversationId, taskId, opening).catch(() => undefined)
      if (closed) return
      setOutput(next)
      if (next) timer = setTimeout(read, 1000)
    }
    void read(true)
    return () => { closed = true; clearTimeout(timer) }
  }, [conversationId, taskId])
  useLayoutEffect(() => {
    if (box.current && follow.current) box.current.scrollTop = box.current.scrollHeight
  }, [output])
  if (!output) return null
  return <div className="background-output">
    {output.truncated ? t('chat:backgroundTruncated') : output.missing && t('chat:backgroundMissing')}
    <pre ref={box} tabIndex={0} onScroll={({ currentTarget: el }) => {
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 2
    }}>{output.text || t('chat:backgroundEmpty')}</pre>
  </div>
}
