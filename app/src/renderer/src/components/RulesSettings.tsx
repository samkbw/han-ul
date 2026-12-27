// 규칙 설정: 전역·프로젝트 규칙 파일 쌍의 지금 상태(파일 내용으로 매번 판단)·문제·상태 바꾸기·상태에 맞는 저장·백업, 처음 실행 질문, 작동 방식 안내.
import './rulesSettings.css'
import { Trans } from 'react-i18next'
import { t } from '../../../shared/i18n'
import { formatDate } from '../../../shared/i18n/format'
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import type { IpcChannels, Project, Provider } from '@shared/ipc-types'
import { api, errText } from '../api'
import { confirmDialog } from '../confirm'
import { RuleChat } from './RuleChat'
import { WorkerRules } from './WorkerRules'
import { UsageRules } from './UsageRules'

type Snap = ReturnType<IpcChannels['rules.get']>
type Choice = 'delete' | 'keep' | 'skip'

/** 합치는 방법: 각 방법의 문제를 그대로 적는다 */
const OPTIONS = [
  { value: 'delete', title: 'rules:optionMerge', good: 'rules:optionMergeGood', bad: 'rules:optionMergeBad' },
  { value: 'keep', title: 'rules:optionSeparate', good: 'rules:optionSeparateGood', bad: 'rules:optionSeparateBad' },
  { value: 'skip', title: 'rules:optionLater', good: 'rules:optionLaterGood', bad: 'rules:optionLaterBad' }
] as const satisfies readonly { value: Choice; title: string; good: string; bad: string }[]

export function RulesMerge({ firstRun = false, onDone }: { firstRun?: boolean; onDone?: () => void }) {
  const [rules, setRules] = useState<Snap | null>(null)
  const [chatOpen, setChatOpen] = useState(false)
  const [choice, setChoice] = useState<Choice>('delete')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const load = async () => { const r = await api.invoke('rules.get'); setRules(r); if (r.choice) setChoice(r.choice) }
  useEffect(() => { void load().catch(e => setError(errText(e))) }, [])
  const work = async (fn: () => Promise<unknown>) => { setError(''); setNote(''); try { await fn(); setNote(t('rules:completed')) } catch (e) { setError(errText(e)) } }
  if (firstRun && !rules) return <p role={error ? 'alert' : 'status'}>{error || t('rules:checkingGlobal')}</p>
  if (firstRun && rules?.state === 'none' && !rules.legacy.trim() && !rules.override) return <>
    <p>{t('rules:setUpLater')}</p>
    <button onClick={() => setChatOpen(true)}>{t('rules:createWithAi')}</button>
    <button onClick={() => void work(async () => { await api.invoke('rules.merge', 'skip'); onDone?.() })}>{t('rules:later')}</button>
    {chatOpen && <RuleChat title={t('rules:globalRules')} projectId={null} aiScope="Global rules" merging={false}
      onApplied={async () => { await api.invoke('rules.merge', 'skip'); onDone?.() }} onClose={() => setChatOpen(false)} />}
    {error && <p role="alert">{error}</p>}
  </>
  return <>
    <p className="muted">{t('rules:currentFiles')}</p>
    {rules?.sources.map(s => <p key={s.file} className="mono small-text">{s.file}</p>)}
    {rules?.legacy.trim() && <p className="muted">{t('rules:legacyMerge')}</p>}
    {OPTIONS.map(o => <div key={o.value} className="rule-option">
      <label className="choice"><input type="radio" checked={choice === o.value} onChange={() => setChoice(o.value)} />{t(o.title)}</label>
      <p className="muted">{t(o.good)}</p>
      <p className={choice === o.value && o.value !== 'skip' ? 'permission-warning' : 'muted'}>{t('rules:problem', { text: t(o.bad) })}</p>
    </div>)}
    <p className="muted">{t('rules:anyOption')}</p>
    <button className={firstRun ? 'primary' : ''} onClick={() => void work(async () => {
      if (choice === 'delete' && !(await confirmDialog({ title: t('rules:mergeFiles'), message: t('rules:mergeFilesConfirm'), confirmLabel: t('rules:continue') }))) return
      await api.invoke('rules.merge', choice); await load(); onDone?.()
    })}>{firstRun ? t('rules:finishChoice') : t('rules:useOption')}</button>
    {note && <p role="status" className="note-text">{note}</p>}{error && <p role="alert" className="error-text">{error}</p>}
  </>
}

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
function RulePair({ title, aiScope, pair, save, change, restore, projectId, reload, legacy = '' }: { title: string; aiScope: string; pair: Pair | null
  projectId: string | null; reload: () => Promise<void>; legacy?: string
  save: (text: string, target: Target) => Promise<void>; change: (a: Action) => Promise<void>; restore: (id: string) => Promise<void> }) {
  const [draft, setDraft] = useState(false)
  const [target, setTarget] = useState<Target | null>(null)
  const [busy, setBusy] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  useEffect(() => {
    if (pair) { setTarget(pair.defaultTarget); setText(textFor(pair.defaultTarget, pair)) }
  }, [pair?.defaultTarget, pair?.texts.claude, pair?.texts.codex])
  if (!pair) return <p className="muted">{t('rules:reading')}</p>
  const work = async (fn: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true); setError(''); setNote('')
    try { await fn(); setNote(t('rules:completed')) } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  const merging = (pair.state !== 'none' && pair.state !== 'merged') || !!legacy.trim()
  const pick = (t: Target) => { setTarget(t); setText(textFor(t, pair)) }
  const compare = async () => {
    if (text !== textFor(target, pair) && !(await confirmDialog({
      title: t('rules:compareAgain'), message: t('rules:compareConfirm'), confirmLabel: t('rules:reload')
    }))) return
    await work(async () => { await reload(); setTarget(pair.defaultTarget); setText(textFor(pair.defaultTarget, pair)) })
  }
  return <div className="rules-pair">
    <h4>{title}</h4>
    <p>{t(STATE_LABEL[pair.state])}</p>
    {legacy.trim() && <p className="muted">{t('rules:legacyExists')}</p>}
    {pair.override && <p className="permission-warning">{t('rules:overrideExists')}</p>}
    <button className="primary" disabled={!!pair.override} onClick={() => setDraft(true)}>{merging ? t('rules:mergeRules') : t('rules:editRules')}</button>
    <button type="button" disabled={busy} onClick={() => void compare()}>{t('rules:compareFiles')}</button>
    {draft && <RuleChat title={title} projectId={projectId} aiScope={aiScope} merging={merging} onApplied={reload} onClose={() => setDraft(false)} />}
    {merging && <details><summary>{t('rules:viewSaved')}</summary>
      <h5>Claude · CLAUDE.md</h5><pre className="rules-file-preview">{pair.texts.claude ?? t('rules:noFile')}</pre>
      <h5>Codex · AGENTS.md</h5><pre className="rules-file-preview">{pair.texts.codex ?? t('rules:noFile')}</pre>
    </details>}
    <details className="rules-details"><summary>{t('rules:fileDetails')}</summary>
      <p className="mono small-text">{pair.files.claude}{pair.texts.claude === null ? t('rules:missingSuffix') : ''}</p>
      <p className="mono small-text">{pair.files.codex}{pair.texts.codex === null ? t('rules:missingSuffix') : ''}</p>
      {!!pair.problems.length && <ul className="rules-problems">{pair.problems.map(p => <li key={p}>{p}</li>)}</ul>}
      {!!pair.duplicates.length && <details><summary>{t('rules:sharedLines', { count: pair.duplicates.length })}</summary>
        <ul className="mono small-text">{pair.duplicates.map(d => <li key={d}>{d}</li>)}</ul></details>}
      {!!pair.actions.length && <div className="card-row">{pair.actions.map(a => <button key={a} className="small" onClick={() => void confirmDialog({ title: t(ACTION_LABEL[a]), message: t(ACTION_CONFIRM[a]), confirmLabel: t('rules:continue') })
        .then(ok => { if (ok) void work(() => change(a)) })}>{t(ACTION_LABEL[a])}</button>)}</div>}
      <div role="radiogroup" aria-label={t('rules:saveLocation', { title })}>{pair.targets.map(t => <label key={t} className="choice">
        <input type="radio" checked={target === t} onChange={() => pick(t)} />{targetLabel(t, pair)}</label>)}</div>
      {target === null && <p className="muted">{t('rules:chooseFile')}</p>}
      {target === 'both' && <p className="permission-warning">{t('rules:bothWarning')}</p>}
      <textarea className="rules-direct-editor" aria-label={title} value={text} disabled={target === null} onChange={e => setText(e.target.value)} />
      <button disabled={target === null} onClick={() => { if (target) void work(() => save(text, target)) }}>{t('common:save')}</button>
      {!!pair.backups.length && <details><summary>{t('rules:backups', { count: pair.backups.length })}</summary>
        {pair.backups.map(b => <p key={b.id} className="card-row"><span className="mono small-text">{formatDate(b.createdAt, { dateStyle: 'medium', timeStyle: 'medium' })} · {b.original}</span>
          <button className="small" onClick={() => void confirmDialog({ title: t('rules:restoreTitle'), message: t('rules:restoreConfirm', { file: b.original }), confirmLabel: t('rules:restore'), danger: true })
            .then(ok => { if (ok) void work(() => restore(b.id)) })}>{t('rules:restoreThis')}</button></p>)}</details>}
    </details>
    {note && <p role="status" className="note-text">{note}</p>}{error && <p role="alert" className="error-text">{error}</p>}
  </div>
}

export type RulesSettingsHandle = { leave: (proceed: () => void) => void }

export function RulesSettings({ project, leadProvider, ref }: { project: Project | null; leadProvider?: Provider; ref?: Ref<RulesSettingsHandle> }) {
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
    <RulePair title={t('rules:globalRules')} aiScope="Global rules" pair={rules} restore={restore} projectId={null} reload={load} legacy={rules?.legacy}
      save={async (text, target) => { await api.invoke('rules.save', text, target); await load() }}
      change={async a => { await api.invoke('rules.change', a); await load() }} />
    <div className="rule-nested">
      <UsageRules key={`${project?.id ?? 'global'}:${usageRulesVersion}`} projectId={project?.id ?? null} leadProvider={leadProvider} onDirtyChange={setUsageDirty}
        onApplied={() => {
          setTeamRulesRefresh(v => v + 1)
          void load().catch(e => setError(errText(e)))
        }} />
    </div>
    </div>
    {project && <div hidden={selectedScope !== 'project'}><p className="muted rule-scope">{t('rules:projectScope')}</p><RulePair key={project.id} title={t('rules:projectTitle', { name: project.name })} aiScope={`Project rules · ${project.name}`} pair={projectRules[project.id] ?? null} restore={restore} projectId={project.id} reload={loadProject}
      save={async (text, target) => { await api.invoke('rules.saveProject', project.id, text, target); await loadProject() }}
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
