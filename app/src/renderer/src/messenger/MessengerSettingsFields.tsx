// 설정 › 메신저: 완료한 방·자동 정리·긴 방 안내(권장값 표시, 권장값으로 되돌리기)
import { useState } from 'react'
import { RECOMMENDED_MESSENGER_SETTINGS, type MessengerSettings } from '@shared/messenger'
import { api, errText } from '../api'
import { useMessengerSettings } from './useMessenger'

export function MessengerSettingsFields({ onError }: { onError: (m: string) => void }) {
  const settings = useMessengerSettings(onError)
  const [days, setDays] = useState<string | null>(null)
  if (!settings) return <div className="skeleton-lines"><span /><span /></div>
  const save = (patch: Partial<MessengerSettings>) => {
    const started = performance.now()
    console.info('[메신저] 설정 저장 시작', patch)
    void api.invoke('messenger.settings', patch)
      .then(() => { setDays(null); console.info(`[메신저] 설정 저장 완료 ${Math.round(performance.now() - started)}ms`) })
      .catch(e => { console.warn(`[메신저] 설정 저장 오류 ${Math.round(performance.now() - started)}ms`, errText(e)); onError(errText(e)) })
  }
  const R = RECOMMENDED_MESSENGER_SETTINGS
  const mark = (on: boolean) => on ? ' (권장)' : ''
  const seg = <T,>(label: string, value: T, options: [T, string][], onPick: (v: T) => void) =>
    <div className="segmented wide" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => <button key={text} role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onPick(v)}>{text}</button>)}
    </div>
  const custom = settings.autoTidyDays !== 0 && settings.autoTidyDays !== R.autoTidyDays
  return <>
    <h3>메신저</h3>
    <div className="field"><span>완료된 대화</span>
      {seg('완료된 대화', settings.readOnly, [[true, `읽기 전용${mark(R.readOnly)}`], [false, `계속 쓰기${mark(!R.readOnly)}`]], v => save({ readOnly: v }))}
      <p className="muted">읽기 전용이면 [다시 열기]·[새로 열기]로 이어 갑니다.</p></div>
    <div className="field"><span>자동 정리</span>
      {seg('자동 정리', custom ? 'custom' : settings.autoTidyDays === 0 ? 'off' : 'rec', [['rec', `${R.autoTidyDays}일 (권장)`], ['off', '끔'], ['custom', '기간 입력']],
        v => { if (v === 'rec') save({ autoTidyDays: R.autoTidyDays }); else if (v === 'off') save({ autoTidyDays: 0 }); else setDays(String(custom ? settings.autoTidyDays : 14)) })}
      {(custom || days !== null) && <p className="card-row"><input type="number" min={1} max={3650} aria-label="자동 정리 기간(일)" value={days ?? String(settings.autoTidyDays)}
        onChange={e => setDays(e.target.value)} /><span>일</span>
        <button className="small" onClick={() => { const n = Number(days ?? settings.autoTidyDays); if (!Number.isSafeInteger(n) || n < 1) onError('기간은 1일 이상으로 입력해 주세요.'); else save({ autoTidyDays: n }) }}>저장</button></p>}
      <p className="muted">이 기간 동안 활동이 없는 대화를 완료 목록으로 옮깁니다("자동 정리" 표시, 다시 쓰면 위로 돌아옴).</p></div>
    <div className="field"><span>긴 대화 안내</span>
      {seg('긴 대화 안내', settings.longHint, [[true, `켬${mark(R.longHint)}`], [false, `끔${mark(!R.longHint)}`]], v => save({ longHint: v }))}</div>
    <button className="small" onClick={() => save(R)}>권장값으로 되돌리기</button>
  </>
}
