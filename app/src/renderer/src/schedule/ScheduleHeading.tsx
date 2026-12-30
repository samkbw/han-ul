// 칸 제목: 진한 이름 + 흐린 설명. 설명은 이 제목의 자리에 다 들어갈 때만 보인다(칸마다 따로 잰다)
import { useLayoutEffect, useRef } from 'react'

export function ScheduleHeading({ name, detail, count, open }: { name: string; detail?: string; count?: string; open: boolean }) {
  const bookmark = useRef<HTMLSpanElement>(null)
  const title = useRef<HTMLElement>(null)
  const note = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const head = bookmark.current?.closest('.schedule-section-head'), text = title.current, extra = note.current
    if (!head || !text || !extra) return
    const fit = () => {
      extra.hidden = false
      extra.hidden = text.scrollWidth > text.clientWidth
    }
    const observer = new ResizeObserver(fit)
    observer.observe(head)
    fit()
    return () => observer.disconnect()
  }, [name, detail, count, open])
  return <span ref={bookmark} className="schedule-bookmark" title={[name, detail].filter(Boolean).join(' ')}>
    <strong ref={title}>{name}</strong>
    {detail && <span ref={note} className="schedule-heading-detail">{detail}</span>}
    {count !== undefined && <span className="schedule-count">{count}</span>}
  </span>
}
