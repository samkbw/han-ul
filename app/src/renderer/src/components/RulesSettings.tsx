// 규칙 설정: 전역·프로젝트 규칙 파일 쌍의 지금 상태(파일 내용으로 매번 판단)·문제·상태 바꾸기·상태에 맞는 저장·백업, 처음 실행 질문, 작동 방식 안내.
import './rulesSettings.css'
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
const OPTIONS: { value: Choice; title: string; good: string; bad: string }[] = [
  { value: 'delete', title: '① 하나로 합치기 (추천)',
    good: '~/.codex/AGENTS.md 한 파일만 고칩니다. Claude는 CLAUDE.md의 @ 줄로 같은 파일을 읽어서, 한울 밖에서 실행해도 두 AI가 같은 규칙을 봅니다.',
    bad: 'CLAUDE.md의 내용이 AGENTS.md로 옮겨지고 CLAUDE.md에는 @ 줄(과 원래 있던 @ 줄)만 남습니다. 먼저 백업하며 아래에서 되돌릴 수 있습니다. Claude만 위한 규칙도 Codex가 읽게 됩니다.' },
  { value: 'keep', title: '② 따로 두기',
    good: '두 파일을 지금 그대로 둡니다. 한울에서 두 파일을 모두 보여 줍니다.',
    bad: '각 AI는 자기 파일만 읽습니다. 한쪽만 고치면 두 AI 규칙이 서로 달라집니다.' },
  { value: 'skip', title: '③ 나중에 정하기',
    good: '아무 파일도 바꾸지 않습니다.',
    bad: '한울에만 저장돼 있던 이전 규칙이 있으면 파일로 옮겨지지 않아 한울 밖에서는 적용되지 않습니다.' }
]

export function RulesMerge({ firstRun = false, onDone }: { firstRun?: boolean; onDone?: () => void }) {
  const [rules, setRules] = useState<Snap | null>(null)
  const [chatOpen, setChatOpen] = useState(false)
  const [choice, setChoice] = useState<Choice>('delete')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const load = async () => { const r = await api.invoke('rules.get'); setRules(r); if (r.choice) setChoice(r.choice) }
  useEffect(() => { void load().catch(e => setError(errText(e))) }, [])
  const work = async (fn: () => Promise<unknown>) => { setError(''); setNote(''); try { await fn(); setNote('완료했습니다.') } catch (e) { setError(errText(e)) } }
  if (firstRun && !rules) return <p role={error ? 'alert' : 'status'}>{error || '전역 규칙을 확인하는 중…'}</p>
  if (firstRun && rules?.state === 'none' && !rules.legacy.trim() && !rules.override) return <>
    <p>전역 규칙은 나중에 설정할 수 있습니다.</p>
    <button onClick={() => setChatOpen(true)}>AI와 전역 규칙 만들기</button>
    <button onClick={() => void work(async () => { await api.invoke('rules.merge', 'skip'); onDone?.() })}>나중에</button>
    {chatOpen && <RuleChat title="전역 규칙" projectId={null} merging={false}
      onApplied={async () => { await api.invoke('rules.merge', 'skip'); onDone?.() }} onClose={() => setChatOpen(false)} />}
    {error && <p role="alert">{error}</p>}
  </>
  return <>
    <p className="muted">지금 있는 전역 규칙 파일:</p>
    {rules?.sources.map(s => <p key={s.file} className="mono small-text">{s.file}</p>)}
    {rules?.legacy.trim() && <p className="muted">한울에만 저장된 이전 전역 규칙도 있습니다. ①·②를 고르면 파일로 옮깁니다.</p>}
    {OPTIONS.map(o => <div key={o.value} className="rule-option">
      <label className="choice"><input type="radio" checked={choice === o.value} onChange={() => setChoice(o.value)} />{o.title}</label>
      <p className="muted">{o.good}</p>
      <p className={choice === o.value && o.value !== 'skip' ? 'permission-warning' : 'muted'}>문제: {o.bad}</p>
    </div>)}
    <p className="muted">어떤 방법이든 괜찮습니다. 나중에 여기서 다시 고르거나 파일을 직접 원하는 대로 나눠·합쳐 써도 됩니다.</p>
    <button className={firstRun ? 'primary' : ''} onClick={() => void work(async () => {
      if (choice === 'delete' && !(await confirmDialog({ title: '규칙 파일 합치기', message: '두 파일을 백업한 뒤 CLAUDE.md 내용을 ~/.codex/AGENTS.md로 옮깁니다. 진행할까요?', confirmLabel: '진행' }))) return
      await api.invoke('rules.merge', choice); await load(); onDone?.()
    })}>{firstRun ? '선택 완료' : '이 방법으로 정하기'}</button>
    {note && <p role="status" className="note-text">{note}</p>}{error && <p role="alert" className="error-text">{error}</p>}
  </>
}

type Pair = ReturnType<IpcChannels['rules.project']>
type Target = Pair['targets'][number]
type Action = Pair['actions'][number]
const STATE_LABEL: Record<Pair['state'], string> = {
  merged: 'Claude와 Codex가 같은 규칙을 사용합니다.',
  mergedKeep: '공용 규칙과 Claude 원본이 함께 있습니다.',
  separate: 'Claude와 Codex가 각자 규칙을 사용합니다.',
  claudeOnly: 'Claude 규칙만 있습니다.',
  codexOnly: 'Codex 규칙만 있습니다.',
  none: '저장된 규칙이 없습니다.'
}
const ACTION_LABEL: Record<Action, string> = { merge: '하나로 합치기', keepOriginal: '합치되 원본 남기기', split: '따로 두기로 되돌리기', cleanDuplicates: 'CLAUDE.md의 겹친 줄 지우기' }
const ACTION_CONFIRM: Record<Action, string> = {
  merge: 'CLAUDE.md의 글을 AGENTS.md로 옮기고 CLAUDE.md에는 @ 줄만 남깁니다.',
  keepOriginal: 'CLAUDE.md에 @ 줄을 넣고 그 글을 AGENTS.md에도 복사합니다. CLAUDE.md의 글은 그대로 둡니다.',
  split: 'CLAUDE.md에서 @ 줄을 빼고 AGENTS.md 내용을 CLAUDE.md로 복사합니다. 이후 두 파일을 따로 고칩니다.',
  cleanDuplicates: 'CLAUDE.md에서 AGENTS.md와 같은 줄을 지웁니다.' }
function targetLabel(t: Target, p: Pair) {
  const merged = p.state === 'merged' || p.state === 'mergedKeep'
  return t === 'codex' ? merged ? 'AGENTS.md (두 AI 모두 읽음)' : 'Codex만 (AGENTS.md)' : t === 'claude' ? 'Claude만 (CLAUDE.md)'
    : t === 'both' ? '둘 다 (두 파일에 같은 글)' : '하나로 (AGENTS.md에 쓰고 CLAUDE.md에 @ 줄)'
}
const textFor = (t: Target | null, p: Pair) => (t === 'claude' ? p.texts.claude : t === 'both' ? p.texts.codex ?? p.texts.claude : p.texts.codex) ?? ''

/** 규칙 파일 한 쌍(전역 또는 프로젝트): 지금 상태·문제·상태 바꾸기·상태에 맞는 저장·백업 되돌리기 */
function RulePair({ title, pair, save, change, restore, projectId, reload, legacy = '' }: { title: string; pair: Pair | null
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
  if (!pair) return <p className="muted">읽는 중…</p>
  const work = async (fn: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true); setError(''); setNote('')
    try { await fn(); setNote('완료했습니다.') } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  const merging = (pair.state !== 'none' && pair.state !== 'merged') || !!legacy.trim()
  const pick = (t: Target) => { setTarget(t); setText(textFor(t, pair)) }
  const compare = async () => {
    if (text !== textFor(target, pair) && !(await confirmDialog({
      title: '규칙 파일 다시 비교', message: '저장하지 않은 편집 내용이 있습니다. 파일에서 다시 읽을까요?', confirmLabel: '다시 읽기'
    }))) return
    await work(async () => { await reload(); setTarget(pair.defaultTarget); setText(textFor(pair.defaultTarget, pair)) })
  }
  return <div className="rules-pair">
    <h4>{title}</h4>
    <p>{STATE_LABEL[pair.state]}</p>
    {legacy.trim() && <p className="muted">한울에 저장된 이전 규칙도 있습니다.</p>}
    {pair.override && <p className="permission-warning">Codex가 우선 적용하는 별도 규칙 파일이 있습니다.</p>}
    <button className="primary" disabled={!!pair.override} onClick={() => setDraft(true)}>{merging ? '규칙 합치기' : '규칙 수정'}</button>
    <button type="button" disabled={busy} onClick={() => void compare()}>파일 다시 비교</button>
    {draft && <RuleChat title={title} projectId={projectId} merging={merging} onApplied={reload} onClose={() => setDraft(false)} />}
    {merging && <details><summary>저장된 규칙 보기</summary>
      <h5>Claude · CLAUDE.md</h5><pre className="rules-file-preview">{pair.texts.claude ?? '파일 없음'}</pre>
      <h5>Codex · AGENTS.md</h5><pre className="rules-file-preview">{pair.texts.codex ?? '파일 없음'}</pre>
    </details>}
    <details className="rules-details"><summary>파일 경로, 직접 수정 및 백업</summary>
      <p className="mono small-text">{pair.files.claude}{pair.texts.claude === null ? ' (없음)' : ''}</p>
      <p className="mono small-text">{pair.files.codex}{pair.texts.codex === null ? ' (없음)' : ''}</p>
      {!!pair.problems.length && <ul className="rules-problems">{pair.problems.map(p => <li key={p}>{p}</li>)}</ul>}
      {!!pair.duplicates.length && <details><summary>두 파일에 같이 있는 줄 {pair.duplicates.length}개</summary>
        <ul className="mono small-text">{pair.duplicates.map(d => <li key={d}>{d}</li>)}</ul></details>}
      {!!pair.actions.length && <div className="card-row">{pair.actions.map(a => <button key={a} className="small" onClick={() => void confirmDialog({ title: ACTION_LABEL[a], message: `${ACTION_CONFIRM[a]}\n바꾸기 전에 두 파일을 백업합니다. 진행할까요?`, confirmLabel: '진행' })
        .then(ok => { if (ok) void work(() => change(a)) })}>{ACTION_LABEL[a]}</button>)}</div>}
      <div role="radiogroup" aria-label={`${title} 저장할 곳`}>{pair.targets.map(t => <label key={t} className="choice">
        <input type="radio" checked={target === t} onChange={() => pick(t)} />{targetLabel(t, pair)}</label>)}</div>
      {target === null && <p className="muted">고칠 파일을 먼저 골라 주세요.</p>}
      {target === 'both' && <p className="permission-warning">저장하면 두 파일이 이 글로 똑같아집니다.</p>}
      <textarea className="rules-direct-editor" aria-label={title} value={text} disabled={target === null} onChange={e => setText(e.target.value)} />
      <button disabled={target === null} onClick={() => { if (target) void work(() => save(text, target)) }}>저장</button>
      {!!pair.backups.length && <details><summary>백업 {pair.backups.length}개</summary>
        {pair.backups.map(b => <p key={b.id} className="card-row"><span className="mono small-text">{new Date(b.createdAt).toLocaleString()} · {b.original}</span>
          <button className="small" onClick={() => void confirmDialog({ title: '백업으로 되돌리기', message: `${b.original}을(를) 이 백업으로 되돌릴까요?\n지금 파일은 먼저 백업합니다.`, confirmLabel: '되돌리기', danger: true })
            .then(ok => { if (ok) void work(() => restore(b.id)) })}>이 백업으로 되돌리기</button></p>)}</details>}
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
  // 사용량 규칙을 적용하면 팀 규칙도 함께 고쳐질 수 있어 다시 읽는다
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
      title: '저장하지 않은 변경 있음',
      message: '변경 내용을 버리고 이 화면을 나갈까요?',
      confirmLabel: '변경 버리기', cancelLabel: '계속 편집', danger: true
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
    <label>적용 범위 <select value={selectedScope} onChange={e => {
      const nextScope = e.target.value === 'project' ? 'project' : 'global'
      if (nextScope !== selectedScope) leave(() => setScope(nextScope))
    }}>
      <option value="global">전역 규칙</option>
      <option value="project" disabled={!project}>이 프로젝트 규칙</option>
    </select></label>
    {error && <p role="alert" className="error-text">{error}</p>}
    <div hidden={selectedScope !== 'global'}>
    <p className="muted rule-scope">Claude·Codex 어디서나 적용</p>
    <RulePair title="전역 규칙" pair={rules} restore={restore} projectId={null} reload={load} legacy={rules?.legacy}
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
    {project && <div hidden={selectedScope !== 'project'}><p className="muted rule-scope">이 프로젝트에서만 적용</p><RulePair key={project.id} title={`이 프로젝트 규칙 · ${project.name}`} pair={projectRules[project.id] ?? null} restore={restore} projectId={project.id} reload={loadProject}
      save={async (text, target) => { await api.invoke('rules.saveProject', project.id, text, target); await loadProject() }}
      change={async a => { await api.invoke('rules.changeProject', project.id, a); await loadProject() }} /></div>}
    <WorkerRules key={teamRulesVersion} refreshVersion={teamRulesRefresh} onDirtyChange={setTeamDirty} />
    <details className="rule-option"><summary>작동 방식</summary>
      <ul className="muted">
        <li>Codex: <span className="mono">~/.codex/AGENTS.md</span>를 스스로 읽습니다. 같은 폴더에 AGENTS.override.md가 있으면 그것만 읽습니다.</li>
        <li>Claude: <span className="mono">~/.claude/CLAUDE.md</span>를 읽습니다. 그 안의 <span className="mono">{rules?.importLine ?? '@~/.codex/AGENTS.md'}</span> 줄은 "이 파일도 같이 읽어라"라는 뜻이라, Claude도 Codex와 같은 파일을 읽습니다.</li>
        <li>그래서 한울 밖(터미널 등)에서 실행해도 같은 규칙이 적용되고, 한울은 같은 규칙을 다시 넣지 않습니다.</li>
        <li>한울 기본 안내(한울 위에서 일한다는 것·역할·도구)는 한울이 실행할 때마다 따로 넣습니다. 파일에는 없습니다.</li>
        <li>한울에서 추가한 계정은 자기 설정 폴더(Claude는 그 폴더의 CLAUDE.md, Codex는 AGENTS.md)만 읽으므로, 그 계정을 실행할 때 한울이 그 폴더에 없는 전역 규칙만 넣습니다(겹치지 않게).</li>
        <li>프로젝트 규칙: 프로젝트 폴더의 AGENTS.md와 CLAUDE.md. CLAUDE.md에 @AGENTS.md 줄이 있으면 Claude도 AGENTS.md를 읽습니다.</li>
        <li>상태는 한울이 따로 기억하지 않고 열 때마다 두 파일 내용으로 정합니다. 한울 밖에서 파일을 고쳐도 다시 열면 그 상태로 보입니다.</li>
        <li>백업: 한울이 규칙 파일을 고치기 전 <span className="mono">{rules?.backupDir ?? '한울 데이터/rule-backups'}</span>에 저장합니다. 각 규칙의 "백업"에서 되돌립니다. 한울 밖에서 파일이 바뀌었으면 덮어쓰지 않습니다.</li>
      </ul>
    </details>
  </>
}
