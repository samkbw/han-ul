// 설정 → 일반 → 언어·언어팩 만들기: 표시 언어 고르기, 언어 팩 만들기·추가·삭제. 바꾼 언어는 다시 시작해야 적용된다.
import { useEffect, useState } from 'react'
import { t } from '../../../shared/i18n'
import type { AddPackResult, BuiltinLanguage, LanguageView } from '../../../shared/i18n/packTypes'
import { api, errText } from '../api'
import { confirmDialog } from '../confirm'

const GUIDE_URL = 'https://github.com/samkbw/han-ul/blob/main/TRANSLATING.md'

export function LanguageSettings({ hidden, onError }: { hidden: boolean; onError: (message: string) => void }) {
  const [view, setView] = useState<LanguageView>()
  const [sample, setSample] = useState<BuiltinLanguage>()
  const fileLanguage = sample ?? (view?.activeCode === 'ko' ? 'ko' : 'en')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [invalid, setInvalid] = useState<Extract<AddPackResult, { status: 'invalid' }>>()
  useEffect(() => {
    const load = () => void api.invoke('settings.language').then(setView).catch(e => onError(errText(e)))
    load()
    return api.onSettingsChanged(change => { if (change === 'language') load() })
  }, [onError])

  const run = async (work: () => Promise<void>) => {
    setBusy(true); setNote(''); setInvalid(undefined); onError('')
    try { await work() } catch (e) { onError(errText(e)) } finally { setBusy(false) }
  }
  const apply = async (next: LanguageView) => {
    setView(next)
    if (next.restartNeeded && await confirmDialog({
      title: t('settings:languageRestartTitle'), message: t('settings:languageRestartMessage'),
      confirmLabel: t('settings:restartNow'), cancelLabel: t('settings:restartLater')
    })) await api.invoke('app.restart')
  }
  const choose = (setting: string) => run(async () => apply(await api.invoke('settings.setLanguage', setting)))
  const create = () => run(async () => { if (await api.invoke('settings.createLanguagePack', fileLanguage)) setNote(t('settings:packFileSaved')) })
  const add = () => run(async () => {
    const result = await api.invoke('settings.addLanguagePack')
    if (result?.status === 'invalid') setInvalid(result)
    if (result?.status !== 'added') return
    setNote(t('settings:packAdded', { name: result.name }))
    if (result.code === result.view.selectedCode || result.code === result.view.activeCode) await apply(result.view)
    else setView(result.view)
  })
  const remove = (code: string, name: string, builtin: boolean) => run(async () => {
    if (!await confirmDialog({ title: t('settings:removePackTitle', { name }), message: builtin ? t('settings:restoreBuiltin') : t('settings:removePackMessage'), confirmLabel: t('common:delete'), danger: true })) return
    const inUse = view?.selectedCode === code || view?.activeCode === code
    const next = await api.invoke('settings.removeLanguagePack', code)
    if (inUse) await apply(next)
    else setView(next)
  })

  if (!view) return null
  const packs = view.languages.filter(language => language.hasPack)
  return <>
    <section hidden={hidden} className="settings-section">
      <h3>{t('settings:language')}</h3>
      <div className="field"><span>{t('settings:displayLanguage')}</span>
        <select aria-label={t('settings:displayLanguage')} value={view.setting} disabled={busy} onChange={e => void choose(e.target.value)}>
          <option value="system">{t('settings:systemLanguage')}</option>
          {view.languages.map(({ code, name, builtin }) => <option key={code} value={code}>{builtin ? name : `${name} (${code})`}</option>)}
        </select>
        <p className="muted">{t('settings:displayLanguageHint')}</p>
      </div>
    </section>
    <section hidden={hidden} className="settings-section">
      <h3>{t('settings:createPack')}</h3>
      <p className="muted">{t('settings:packIntro')}</p>
      <ol className="language-pack-steps">
        <li><strong>{t('settings:packStepSave')}</strong>
          <p className="muted">{t('settings:packSaveHint')}</p>
          <div className="card-row">
            <select aria-label={t('settings:packFileLanguage')} value={fileLanguage} disabled={busy} onChange={e => setSample(e.target.value as BuiltinLanguage)}>
              {view.languages.filter(language => language.builtin).map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
            </select>
            <button className="small" disabled={busy} onClick={() => void create()}>{t('settings:savePack')}</button>
          </div>
        </li>
        <li><strong>{t('settings:packStepEdit')}</strong>
          <p className="muted">{t('settings:packEditHint')}</p>
          <p className="muted">{t('settings:packEditExample')}</p>
          <p className="muted">{t('settings:packNewLanguage')}</p>
          <button className="small" onClick={() => void api.invoke('links.openWeb', GUIDE_URL).catch(e => onError(errText(e)))}>{t('settings:packGuide')}</button>
        </li>
        <li><strong>{t('settings:packStepAdd')}</strong>
          <p className="muted">{t('settings:packAddHint')}</p>
          <button className="small" disabled={busy} onClick={() => void add()}>{t('settings:addPack')}</button>
        </li>
      </ol>
      {packs.length > 0 && <div className="field"><span>{t('settings:installedPacks')}</span></div>}
      {packs.map(({ code, name, builtin }) => <p key={code} className="card-row">
        <span>{builtin ? t('settings:customPack', { name }) : `${name} (${code})`}</span>
        {code === view.activeCode && <span className="muted">{t('settings:packInUse')}</span>}
        <button className="small" disabled={busy} aria-label={t('settings:removePackLabel', { name })} onClick={() => void remove(code, name, builtin)}>{t('common:delete')}</button></p>)}
      {note && <p role="status" className="note-text">{note}</p>}
      {invalid && <div role="alert" className="error-text"><p>{t('settings:packRejected')}</p>
        <ul>{invalid.problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>
        {invalid.more > 0 && <p>{t('settings:packMoreProblems', { count: invalid.more })}</p>}</div>}
    </section>
  </>
}
