// 규칙 설정: 전역·프로젝트 규칙 파일 쌍의 지금 상태(파일 내용으로 매번 판단)·문제·상태 바꾸기·상태에 맞는 저장·백업, 처음 실행 질문, 작동 방식 안내.
import './rulesSettings.css'
import { Trans } from 'react-i18next'
import { t } from '../../../shared/i18n'
import { formatDate } from '../../../shared/i18n/format'
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import type { IpcChannels, Project, Provider } from '@shared/ipc-types'
import { api, errText } from '../api'
import { confirmDialog } from '../confirm'
import { ComparisonEditor } from '../workspace/DiffTab'
import { RuleChat } from './RuleChat'
import { WorkerRules } from './WorkerRules'
import { UsageRules } from './UsageRules'

type Snap = ReturnType<IpcChannels['rules.get']>
type Pair = ReturnType<IpcChannels['rules.project']>
type Target = Pair['targets'][number]
type Action = Pair['actions'][number]
const STATE_LABEL = {
  merged: 'rules:stateMerged',
  mergedKeep: 'rules:stateMergedKeep',
  separate: 'rules:stateSeparate',
  claudeOnly: 'rules:stateClaudeOnly',
  codexOnly: 'rules:stateCodexOnly',
  none: 'rules:stateNone'
} as const satisfies Record<Pair['state'], string>
const ACTION_LABEL = {
  merge: 'rules:actionMerge', keepOriginal: 'rules:actionKeepOriginal', split: 'rules:actionSplit', cleanDuplicates: 'rules:actionCleanDuplicates'
} as const satisfies Record<Action, string>
const ACTION_CONFIRM = {
  merge: 'rules:confirmMerge', keepOriginal: 'rules:confirmKeepOriginal', split: 'rules:confirmSplit', cleanDuplicates: 'rules:confirmCleanDuplicates'
} as const satisfies Record<Action, string>
function targetLabel(target: Target, p: Pair) {
  const merged = p.state === 'merged' || p.state === 'mergedKeep'
  return target === 'codex' ? merged ? t('rules:targetShared') : t('rules:targetCodex') : target === 'claude' ? t('rules:targetClaude')
    : target === 'both' ? t('rules:targetBoth') : t('rules:targetMerge')
}
const textFor = (t: Target | null, p: Pair) => (t === 'claude' ? p.texts.claude : t === 'both' ? p.texts.codex ?? p.texts.claude : p.texts.codex) ?? ''

/** 규칙 파일 한 쌍(전역 또는 프로젝트): 지금 상태·문제·상태 바꾸기·상태에 맞는 저장·백업 되돌리기 */
export function RulePair({ signedIn, onDone, title, aiScope, pair, save, change, restore, projectId, reload, legacy = '' }: { title: string; aiScope: string; pair: Pair | null
  signedIn: boolean; onDone?: () => void; projectId: string | null; reload: () => Promise<void>; legacy?: string
  save: (text: string, target: Target, expected: Pair['texts'] | null) => Promise<boolean>; change?: (a: Action) => Promise<void>; restore?: (id: string) => Promise<void> }) {
  /** 편집을 시작할 때의 내용. 편집 중에 다시 읽어도 입력한 글과 이 기준은 그대로 둔다 */
  const [edited, setEdited] = useState<Pair | null>(null)
  const editing = !!edited
  /** 저장이 멈춘 뒤 다시 읽은 지금 파일 내용 */
  const [conflict, setConflict] = useState<Pair | null>(null)
  const [comparing, setComparing] = useState(false)
  const [choice, setChoice] = useState<'delete' | 'keep'>('delete')
  const [draft, setDraft] = useState(false)
  const [target, setTarget] = useState<Target | null>(null)
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => {
    if (pair && !editing) { setTarget(pair.defaultTarget); setText(textFor(pair.defaultTarget, pair)) }
  }, [editing, pair?.defaultTarget, pair?.texts.claude, pair?.texts.codex])
  const readNow = (): Promise<Pair> => projectId ? api.invoke('rules.project', projectId) : api.invoke('rules.get')
  useEffect(() => {
    if (!comparing || !projectId) return
    return api.onFsChanged(event => {
      if (event.projectId !== projectId || !['AGENTS.md', 'CLAUDE.md'].includes(event.relPath)) return
      void readNow().then(setConflict).catch(e => setError(errText(e)))
    })
  }, [comparing, projectId])
  if (!pair) return <p className="muted">{t('rules:reading')}</p>
  const work = async (fn: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true); setError(''); setNote('')
    try { if (await fn() !== false) setNote(t('rules:completed')) } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  const shared = pair.state === 'merged' || pair.state === 'mergedKeep'
  const otherActions = pair.actions.filter(a => a !== 'merge' || shared)
  const empty = pair.state === 'none' && !legacy.trim()
  const merging = !shared && !empty
  const apply = (value: 'delete' | 'keep') => work(async () => {
    await api.invoke('rules.merge', value)
    if (onDone) onDone()
    else await reload()
  })
  const pick = (t: Target | null) => { setTarget(t); setText(textFor(t, edited ?? pair)) }
  const endEdit = () => { setEdited(null); setConflict(null); setComparing(false) }
  const saveEdit = (from: Pair, overwrite = false) => work(async () => {
    if (!target) return false
    if (await save(text, target, overwrite ? null : from.texts)) { endEdit(); return true }
    setConflict(await readNow())
    return false
  })
  const compareEdit = () => comparing ? setComparing(false) : void work(async () => { setConflict(await readNow()); setComparing(true); return false })
  const loadFile = async (from: Pair) => {
    if (text !== textFor(target, from) && !(await confirmDialog({ title: t('workspace:unsavedChanges'), message: t('rules:confirmReload'),
      confirmLabel: t('workspace:reloadFromDisk'), danger: true }))) return
    await work(async () => {
      const now = await readNow(), next = target && now.targets.includes(target) ? target : now.defaultTarget
      setEdited(now); setTarget(next); setText(textFor(next, now)); setConflict(null); setComparing(false)
      return false
    })
  }
  // 덮어쓸 파일과 밖에서 바뀐 파일을 보여 준다
  const compared = edited && conflict && comparing ? (['codex', 'claude'] as const).filter(key =>
    target === 'both' || key === (target === 'claude' ? 'claude' : 'codex') || conflict.texts[key] !== edited.texts[key]) : []
  const compare = async () => {
    if (text !== textFor(target, pair) && !(await confirmDialog({
      title: t('rules:compareAgain'), message: t('rules:compareConfirm'), confirmLabel: t('rules:reload')
    }))) return
    await work(async () => { await reload(); setTarget(pair.defaultTarget); setText(textFor(pair.defaultTarget, pair)) })
  }
  return <div className="rules-pair">
    {!onDone && <h4>{title}</h4>}
    <p>{t(STATE_LABEL[pair.state])}</p>
    {legacy.trim() && <p className="muted">{t('rules:legacyMerge')}</p>}
    {pair.override ? <p className="permission-warning">{t('rules:overrideExists')}</p> :
      (shared && legacy.trim()) || (merging && onDone) ? <>
        {!shared && <>
          <label className="choice"><input type="radio" checked={choice === 'delete'} onChange={() => setChoice('delete')} />{t('rules:actionMerge')} {t('rules:recommended')}</label>
          <p className="muted">{t('rules:optionMergeGood')}</p>
          <label className="choice"><input type="radio" checked={choice === 'keep'} onChange={() => setChoice('keep')} />{t('rules:optionSeparate')}</label>
          <p className="muted">{!legacy.trim() && t('rules:optionSeparateGood')} {t('rules:separateHint')}</p>
        </>}
        <button className="primary" disabled={busy} onClick={() => void apply(shared ? 'keep' : choice)}>{t('common:apply')}</button>
      </> : edited ? <>
        {!empty && <div role="radiogroup" aria-label={t('rules:saveLocation', { title })}>{edited.targets.map(t => <label key={t} className="choice">
          <input type="radio" checked={target === t} onChange={() => pick(t)} />{targetLabel(t, edited)}</label>)}</div>}
        {target === null && <p className="muted">{t('rules:chooseFile')}</p>}
        {target === 'both' && <p className="permission-warning">{t('rules:bothWarning')}</p>}
        {conflict && <div className="notice" role="alert">{t('rules:changedOutside')}
          <button type="button" aria-pressed={comparing} disabled={busy} onClick={compareEdit}>{t('workspace:compare')}</button>
          <button type="button" disabled={busy} onClick={() => void saveEdit(edited, true)}>{t('workspace:overwrite')}</button>
          <button type="button" disabled={busy} onClick={() => void loadFile(edited)}>{t('workspace:reloadFromDisk')}</button>
        </div>}
        {conflict && compared.map(key => { const name = key === 'codex' ? 'AGENTS.md' : 'CLAUDE.md'; return <div key={key} className="rules-comparison">
          <p className="git-diff-path">{name} · {t('workspace:diskComparison')}</p>
          <ComparisonEditor path={name} result={{ original: conflict.texts[key] ?? '', modified: text }} />
        </div> })}
        <textarea className="rules-direct-editor" aria-label={title} value={text} disabled={target === null} onChange={e => setText(e.target.value)} />
        <div className="card-row">
          <button disabled={busy || target === null} onClick={() => void saveEdit(edited)}>{t('common:save')}</button>
          <button disabled={busy} onClick={endEdit}>{t('common:cancel')}</button>
        </div>
      </> : <>
        {empty && <p className="muted">{t('rules:addHint')}</p>}
        <div className="card-row">
          {merging && change && <button onClick={() => void confirmDialog({ title: t('rules:actionMerge'), message: t('rules:confirmMerge'), confirmLabel: t('rules:continue') })
            .then(ok => { if (ok) void (pair.state === 'none' ? apply('delete') : work(() => change('merge'))) })}>{t('rules:actionMerge')}</button>}
          {merging && legacy.trim() && <button disabled={busy} onClick={() => void apply('keep')}>{t('rules:optionSeparate')}</button>}
          {signedIn && <button className="primary" onClick={() => setDraft(true)}>{empty ? t('rules:addAi') : merging ? t('rules:mergeAi') : t('rules:editWithAi')}</button>}
          <button onClick={() => setEdited(pair)}>{empty ? t('rules:addManual') : t('rules:editManual')}</button>
          {!onDone && <button type="button" disabled={busy} onClick={() => void compare()}>{t('rules:compareFiles')}</button>}
        </div>
      </>}
    {draft && <RuleChat title={title} projectId={projectId} aiScope={aiScope} merging={merging} onApplied={reload} onClose={() => setDraft(false)} />}
    {!onDone && merging && <details><summary>{t('rules:viewSaved')}</summary>
      <h5>Claude · CLAUDE.md</h5><pre className="rules-file-preview">{pair.texts.claude ?? t('rules:noFile')}</pre>
      <h5>Codex · AGENTS.md</h5><pre className="rules-file-preview">{pair.texts.codex ?? t('rules:noFile')}</pre>
    </details>}
    {change && restore && <details className="rules-details"><summary>{t('rules:fileDetails')}</summary>
      <p className="mono small-text">{pair.files.claude}{pair.texts.claude === null ? t('rules:missingSuffix') : ''}</p>
      <p className="mono small-text">{pair.files.codex}{pair.texts.codex === null ? t('rules:missingSuffix') : ''}</p>
      {!!pair.problems.length && <ul className="rules-problems">{pair.problems.map(p => <li key={p}>{p}</li>)}</ul>}
      {!!pair.duplicates.length && <details><summary>{t('rules:sharedLines', { count: pair.duplicates.length })}</summary>
        <ul className="mono small-text">{pair.duplicates.map(d => <li key={d}>{d}</li>)}</ul></details>}
      {!pair.override && !editing && !legacy.trim() && otherActions.length > 0 && <div className="card-row">{otherActions.map(a => <button key={a} className="small" onClick={() => void confirmDialog({ title: t(ACTION_LABEL[a]), message: t(ACTION_CONFIRM[a]), confirmLabel: t('rules:continue') })
        .then(ok => { if (ok) void work(() => change(a)) })}>{t(ACTION_LABEL[a])}</button>)}</div>}
      {!editing && !!pair.backups.length && <details><summary>{t('rules:backups', { count: pair.backups.length })}</summary>
        {pair.backups.map(b => <p key={b.id} className="card-row"><span className="mono small-text">{formatDate(b.createdAt, { dateStyle: 'medium', timeStyle: 'medium' })} · {b.original}</span>
          <button className="small" onClick={() => void confirmDialog({ title: t('rules:restoreTitle'), message: t('rules:restoreConfirm', { file: b.original }), confirmLabel: t('rules:restore'), danger: true })
            .then(ok => { if (ok) void work(() => restore(b.id)) })}>{t('rules:restoreThis')}</button></p>)}</details>}
    </details>}
    {note && <p role="status" className="note-text">{note}</p>}{error && <p role="alert" className="error-text">{error}</p>}
  </div>
}

export type RulesSettingsHandle = { leave: (proceed: () => void) => void }

export function RulesSettings({ signedIn, project, leadProvider, ref }: { signedIn: boolean; project: Project | null; leadProvider?: Provider; ref?: Ref<RulesSettingsHandle> }) {
  const [rules, setRules] = useState<Snap | null>(null)
  const [projectRules, setProjectRules] = useState<Record<string, Pair>>({})
  const [scope, setScope] = useState<'global' | 'project'>('global')
  const [error, setError] = useState('')
  // 열 때마다 파일을 다시 읽는다(한울 밖에서 고친 것도 따라간다)
  const load = async () => setRules(await api.invoke('rules.get'))
  const loadProject = async () => {
    if (!project) return
    const pair = await api.invoke('rules.project', project.id)
    setProjectRules(previous => ({ ...previous, [project.id]: pair }))
  }
  const selectedScope = project ? scope : 'global'
  // 사용량 규칙을 적용하면 팀원 규칙도 함께 고쳐질 수 있어 다시 읽는다
  const [teamRulesVersion, setTeamRulesVersion] = useState(0)
  const [teamRulesRefresh, setTeamRulesRefresh] = useState(0)
  const [usageRulesVersion, setUsageRulesVersion] = useState(0)
  const dirty = useRef({ team: false, usage: false })
  const confirmingLeave = useRef(false)
  const setTeamDirty = useCallback((value: boolean) => { dirty.current.team = value }, [])
  const setUsageDirty = useCallback((value: boolean) => { dirty.current.usage = value }, [])
  const leave = (proceed: () => void) => {
    if (confirmingLeave.current) return
    if (!dirty.current.team && !dirty.current.usage) { proceed(); return }
    confirmingLeave.current = true
    void confirmDialog({
      title: t('rules:unsaved'),
      message: t('rules:leaveConfirm'),
      confirmLabel: t('rules:discard'), cancelLabel: t('rules:keepEditing'), danger: true
    }).then(ok => {
      confirmingLeave.current = false
      if (!ok) return
      if (dirty.current.team) setTeamRulesVersion(v => v + 1)
      if (dirty.current.usage) setUsageRulesVersion(v => v + 1)
      proceed()
    })
  }
  useImperativeHandle(ref, () => ({ leave }))
  useEffect(() => {
    void (selectedScope === 'global' ? load() : loadProject()).catch(e => setError(errText(e)))
  }, [project?.id, selectedScope])
  const restore = async (id: string) => { await api.invoke('rules.restore', id); await (selectedScope === 'global' ? load() : loadProject()) }
  return <>
    <label>{t('rules:scope')} <select value={selectedScope} onChange={e => {
      const nextScope = e.target.value === 'project' ? 'project' : 'global'
      if (nextScope !== selectedScope) leave(() => setScope(nextScope))
    }}>
      <option value="global">{t('rules:globalRules')}</option>
      <option value="project" disabled={!project}>{t('rules:projectRules')}</option>
    </select></label>
    {error && <p role="alert" className="error-text">{error}</p>}
    <div hidden={selectedScope !== 'global'}>
    <p className="muted rule-scope">{t('rules:globalScope')}</p>
    <RulePair signedIn={signedIn} title={t('rules:globalRules')} aiScope="Global rules" pair={rules} restore={restore} projectId={null} reload={load} legacy={rules?.legacy}
      save={async (text, target, expected) => { try { return await api.invoke('rules.save', text, target, expected) } finally { await load() } }}
      change={async a => { await api.invoke('rules.change', a); await load() }} />
    <div className="rule-nested">
      <UsageRules key={`${project?.id ?? 'global'}:${usageRulesVersion}`} projectId={project?.id ?? null} leadProvider={leadProvider} onDirtyChange={setUsageDirty}
        onApplied={() => {
          setTeamRulesRefresh(v => v + 1)
          void load().catch(e => setError(errText(e)))
        }} />
    </div>
    </div>
    {project && <div hidden={selectedScope !== 'project'}><p className="muted rule-scope">{t('rules:projectScope')}</p><RulePair signedIn={signedIn} key={project.id} title={t('rules:projectTitle', { name: project.name })} aiScope={`Project rules · ${project.name}`} pair={projectRules[project.id] ?? null} restore={restore} projectId={project.id} reload={loadProject}
      save={async (text, target, expected) => { try { return await api.invoke('rules.saveProject', project.id, text, target, expected) } finally { await loadProject() } }}
      change={async a => { await api.invoke('rules.changeProject', project.id, a); await loadProject() }} /></div>}
    <WorkerRules key={teamRulesVersion} refreshVersion={teamRulesRefresh} onDirtyChange={setTeamDirty} />
    <details className="rule-option"><summary>{t('rules:howItWorks')}</summary>
      <ul className="muted">
        <li><Trans ns="rules" i18nKey="howCodex" components={{ mono: <span className="mono" /> }} /></li>
        <li><Trans ns="rules" i18nKey="howClaude" values={{ line: rules?.importLine ?? '@~/.codex/AGENTS.md' }} components={{ mono: <span className="mono" /> }} /></li>
        <li>{t('rules:howOutside')}</li>
        <li>{t('rules:howBuiltIn')}</li>
        <li>{t('rules:howAccounts')}</li>
        <li>{t('rules:howProject')}</li>
        <li>{t('rules:howState')}</li>
        <li><Trans ns="rules" i18nKey="howBackup" values={{ folder: rules?.backupDir ?? t('rules:backupFolder') }} components={{ mono: <span className="mono" /> }} /></li>
      </ul>
    </details>
  </>
}
