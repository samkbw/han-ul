import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import { DEFAULT_SUMMARY_TIMES, SCHEDULE_PREVIEW_DAYS, validScheduleTime, type ScheduleSettings } from '@shared/schedule'
import { api, errText } from '../api'
import { ReminderSelect } from './ScheduleForm'
import { scheduleRequest } from './requests'
import './schedule.css'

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
    <h3>{t('schedule:settings')}</h3>
    {error && <p className="error-text" role="alert">{error}</p>}
    {settings && <fieldset className="schedule-settings" disabled={saving}>
      <label className="switch"><input type="checkbox" role="switch" checked={settings.showUpcoming !== false} onChange={e => save({ showUpcoming: e.target.checked })} /><span className="switch-track" aria-hidden="true" />{t('schedule:showUpcoming')}</label>
      <label className="field"><span>{t('schedule:upcomingDays')}</span>
        <select value={settings.upcomingDays ?? SCHEDULE_PREVIEW_DAYS} onChange={e => save({ upcomingDays: Number(e.target.value) })}>
          {Array.from({ length: 90 }, (_, i) => <option key={i} value={i + 1}>{i + 1}{t('schedule:days')}</option>)}
        </select></label>
      <label className="switch"><input type="checkbox" role="switch" checked={settings.showPast !== false} onChange={e => save({ showPast: e.target.checked })} /><span className="switch-track" aria-hidden="true" />{t('schedule:showPast')}</label>
      <label className="field"><span>{t('schedule:pastDays')}</span>
        <select value={settings.pastDays ?? SCHEDULE_PREVIEW_DAYS} onChange={e => save({ pastDays: Number(e.target.value) })}>
          {Array.from({ length: 90 }, (_, i) => <option key={i} value={i + 1}>{i + 1}{t('schedule:days')}</option>)}
        </select></label>
      <label className="switch"><input type="checkbox" role="switch" checked={settings.notifications !== false}
        onChange={e => save({ notifications: e.target.checked })} /><span className="switch-track" aria-hidden="true" />{t('schedule:receiveAlerts')}</label>
      <label className="switch"><input type="checkbox" role="switch" checked={settings.defaultNotifications !== false}
        onChange={e => save({ defaultNotifications: e.target.checked })} /><span className="switch-track" aria-hidden="true" />{t('schedule:defaultAlerts')}</label>
      <label className="field"><span>{t('schedule:defaultAdvance')}</span>
        <ReminderSelect value={settings.advance} onChange={advance => save({ advance })} /></label>
      <div className="field">
        <strong>{t('schedule:summaryTimes')}</strong>
        {(summaryDraft ?? settings.summaryTimes ?? DEFAULT_SUMMARY_TIMES).map((value, index, times) => <div className="card-row" key={index}>
          <input aria-label={t('schedule:summaryTime', { number: index + 1 })} type="time" value={value} onChange={event =>
            setSummaryDraft(times.map((time, i) => i === index ? event.target.value : time))} />
          <button type="button" className="small" onClick={() => setSummaryDraft(times.filter((_, i) => i !== index))}>{t('common:delete')}</button>
        </div>)}
        <div className="card-row">
          <button type="button" className="small" onClick={() => setSummaryDraft([...(summaryDraft ?? settings.summaryTimes ?? DEFAULT_SUMMARY_TIMES), ''])}>{t('schedule:addTime')}</button>
          {summaryDraft && <button type="button" className="small primary" disabled={!summaryDraft.every(validScheduleTime) || new Set(summaryDraft).size !== summaryDraft.length}
            onClick={() => save({ summaryTimes: summaryDraft })}>{t('schedule:saveTime')}</button>}
        </div>
      </div>
    </fieldset>}
  </>
}
