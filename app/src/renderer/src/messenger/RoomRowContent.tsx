import { formatDate } from '../../../shared/i18n/format'
import type { ReactNode } from 'react'
import { formatRoomTime } from '@shared/messenger'

export interface RoomRowDetails {
  lastActiveAt: number
  preview?: string
}

export function RoomRowContent({ title, icon, details, menu, badges, onSelect, selected }: {
  title: string; icon?: ReactNode; details: RoomRowDetails; menu?: ReactNode; badges?: ReactNode
  onSelect: () => void; selected: boolean
}) {
  const date = new Date(details.lastActiveAt)
  return <>
    <span className="messenger-room-icon">{icon}</span>
    <div className="messenger-room-line">
      <button type="button" className="messenger-room" aria-current={selected || undefined}
        onClick={event => { event.stopPropagation(); onSelect() }}>
        <strong className="project-name" title={title}>{title}</strong>
      </button>
      {menu}
      <time dateTime={date.toISOString()} title={formatDate(date, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })}>{formatRoomTime(details.lastActiveAt)}</time>
    </div>
    <div className="messenger-room-line messenger-room-detail">
      <span className="messenger-room-preview">{details.preview}</span>
      {badges}
    </div>
  </>
}
