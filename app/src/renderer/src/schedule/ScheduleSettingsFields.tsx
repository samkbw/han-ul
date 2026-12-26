import { useEffect, useState } from 'react'
import { DEFAULT_SUMMARY_TIMES, SCHEDULE_PREVIEW_DAYS, validScheduleTime, type ScheduleSettings } from '@shared/schedule'
import { api, errText } from '../api'
import { ReminderSelect } from './ScheduleForm'
import { scheduleRequest } from './requests'

export function ScheduleSettingsFields({ onError }: { onError: (message: string) => void }) {
  const [settings, setSettings] = useState<ScheduleSettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [summaryDraft, setSummaryDraft] = useState<string[]>()
  useEffect(() => {
    void scheduleRequest('알림 설정 읽기', () => api.invoke('schedule.settings')).then(setSettings).catch(e => setError(errText(e)))
  }, [])
  function save(patch: Partial<ScheduleSettings>) {
    setSaving(true)
    void scheduleRequest('알림 설정 저장', () => api.invoke('schedule.settings', patch))
      .then(value => { setSettings(value); if (patch.summaryTimes !== undefined) setSummaryDraft(undefined) })
      .catch(e => onError(errText(e))).finally(() => setSaving(false))
  }
  return <>
    <h3>일정·알림</h3>
    {error && <p className="error-text" role="alert">{error}</p>}
    {settings && <fieldset className="schedule-settings" disabled={saving}>
      <label><input type="checkbox" checked={settings.showUpcoming !== false} onChange={e => save({ showUpcoming: e.target.checked })} /> 예정 일정 표시</label>
      <label className="field"><span>앞으로 표시할 기간</span>
        <select value={settings.upcomingDays ?? SCHEDULE_PREVIEW_DAYS} onChange={e => save({ upcomingDays: Number(e.target.value) })}>
          {Array.from({ length: 90 }, (_, i) => <option key={i} value={i + 1}>{i + 1}일</option>)}
        </select></label>
      <label><input type="checkbox" checked={settings.showPast !== false} onChange={e => save({ showPast: e.target.checked })} /> 미완료 기록 표시</label>
      <label className="field"><span>지난 일정 표시 기간</span>
        <select value={settings.pastDays ?? SCHEDULE_PREVIEW_DAYS} onChange={e => save({ pastDays: Number(e.target.value) })}>
          {Array.from({ length: 90 }, (_, i) => <option key={i} value={i + 1}>{i + 1}일</option>)}
        </select></label>
      <label className="switch"><input type="checkbox" role="switch" checked={settings.notifications !== false}
        onChange={e => save({ notifications: e.target.checked })} /><span className="switch-track" aria-hidden="true" /> 일정 알림 받기</label>
      <label className="switch"><input type="checkbox" role="switch" checked={settings.defaultNotifications !== false}
        onChange={e => save({ defaultNotifications: e.target.checked })} /><span className="switch-track" aria-hidden="true" /> 새 일정 알림 기본값</label>
      <label className="field"><span>기본 미리 알림</span>
        <ReminderSelect value={settings.advance} onChange={advance => save({ advance })} /></label>
      <div className="field">
        <strong>할 일·지난 일정 안내 시간</strong>
        {(summaryDraft ?? settings.summaryTimes ?? DEFAULT_SUMMARY_TIMES).map((value, index, times) => <div className="schedule-actions" key={index}>
          <input aria-label={`안내 시간 ${index + 1}`} type="time" value={value} onChange={event =>
            setSummaryDraft(times.map((time, i) => i === index ? event.target.value : time))} />
          <button type="button" className="small" onClick={() => setSummaryDraft(times.filter((_, i) => i !== index))}>삭제</button>
        </div>)}
        <div className="schedule-actions">
          <button type="button" className="small" onClick={() => setSummaryDraft([...(summaryDraft ?? settings.summaryTimes ?? DEFAULT_SUMMARY_TIMES), ''])}>시간 추가</button>
          {summaryDraft && <button type="button" className="small primary" disabled={!summaryDraft.every(validScheduleTime) || new Set(summaryDraft).size !== summaryDraft.length}
            onClick={() => save({ summaryTimes: summaryDraft })}>시간 저장</button>}
        </div>
      </div>
    </fieldset>}
  </>
}
