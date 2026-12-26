import { useEffect, useRef, type ReactNode } from 'react'
import { requestClose } from '../closeConfirm'
import type { Occurrence, ScheduleInput, ScheduleSettings } from '@shared/schedule'
import { ScheduleForm } from './ScheduleForm'
import { api } from '../api'

/** 바깥을 누르면 닫는다. confirmDiscard면 입력한 내용이 있을 때 버릴지 묻는다 */
export function ScheduleDialog({ title, children, onClose, confirmDiscard = false }: { title: string; children: ReactNode; onClose: () => void; confirmDiscard?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const edited = useRef(false)
  const pressedOutside = useRef(false)
  const pending = useRef(false)
  useEffect(() => { dialog.current?.showModal() }, [])
  const request = () => void requestClose(pending, confirmDiscard && edited.current, () => dialog.current?.close())
  const outside = (event: React.MouseEvent) => {
    const box = dialog.current?.getBoundingClientRect()
    return !!box && event.target === dialog.current && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)
  }
  return <dialog className="schedule-dialog" ref={dialog} role="dialog" aria-modal="true" aria-label={title} onClose={onClose}
    onCancel={event => { event.preventDefault(); request() }}
    onInput={() => { edited.current = true }}
    onMouseDown={event => { pressedOutside.current = outside(event) }}
    onClick={event => {
      const clickedOutside = pressedOutside.current && outside(event)
      pressedOutside.current = false
      if (clickedOutside) request()
    }}>
    <div className="schedule-dialog-content"><div className="panel-head"><h2>{title}</h2><button className="icon-btn" aria-label="닫기" title="닫기 (Esc)" onClick={() => dialog.current?.close()}>×</button></div>
    {children}</div>
  </dialog>
}

export function ScheduleEditor({ date, item, editing, settings, busy, error, onSave, onClose }: {
  date: string; item?: Occurrence; editing?: boolean; settings: ScheduleSettings; busy: boolean; error: string
  onSave: (input: ScheduleInput) => void; onClose: () => void
}) {
  return <ScheduleDialog title={editing ? '수정' : '일정 추가'} onClose={onClose} confirmDiscard>
    {error && <p className="error-text" role="alert">{error}</p>}
    <ScheduleForm today={date} copy={item} editing={editing} settings={settings}
      busy={busy} onSave={onSave} onCancel={onClose} />
  </ScheduleDialog>
}

export function ScheduleRemoval({ item, action, busy, error, run, onClose }: {
  item: Occurrence; action: 'drop' | 'delete'; busy: boolean; error?: string
  run: (work: () => Promise<unknown>) => void; onClose: () => void
}) {
  return <ScheduleDialog title={action === 'drop' ? '일정 드롭' : '일정 삭제'} onClose={onClose}>
    <p>{item.title}</p><p>{action === 'drop' ? '이후 일정과 알림을 중단합니다. 드롭 기록은 남습니다.' : '이 일정의 기록을 삭제할까요?'}</p>
    {error && <p className="error-text" role="alert">{error}</p>}
    <button className="small" disabled={busy} onClick={() => run(() => action === 'drop'
      ? api.invoke('schedule.drop', item.id, item.date) : api.invoke('schedule.mark', item.id, item.date, 'deleted'))}>
      {action === 'drop' ? '드롭하기' : '삭제'}</button>
  </ScheduleDialog>
}
