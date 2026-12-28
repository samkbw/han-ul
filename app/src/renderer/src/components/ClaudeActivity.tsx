import { memo, useReducer, useState, type ReactNode } from 'react'
import type { TranscriptActivity as Activity } from '@shared/ipc-types'
import { t } from '../../../shared/i18n'
import { claudeExpanded, toggleClaude } from '../chatActivities'
import {
  contentText, displayDiff, entryState, fields, fileName, groupState, groupTitle, isShell, kind, outputImages, readBody, shellBody, str, toolTitle, webBody,
  type ClaudeEntry, type ClaudeGroup
} from '../claudeActivities'
import { ClaudeThinking } from './ChatActivity'
import { ReplyLink } from './LinkMenu'
import { CopyButton } from './CopyButton'
import { ImagePreview, ImageViewer } from './SentFiles'
import { activityDiffFiles } from './ProgressCards'
import { QuestionHistory } from './QuestionCard'

interface Context {
  scope: string
  onFile: (path: string) => void
  onError: (error: unknown) => void
}

function Disclosure({ scope, id, title, state, children }: {
  scope: string; id: string; title: ReactNode; state: ReturnType<typeof entryState>; children: () => ReactNode
}) {
  const [, refresh] = useReducer(n => n + 1, 0)
  const open = claudeExpanded(scope, id)
  return <div className="chat-activity claude-activity">
    <button type="button" className="claude-toggle" aria-expanded={open} onClick={() => { toggleClaude(scope, id); refresh() }}>
      <span className="chat-tool-dot" data-state={state} aria-hidden="true" />
      <span role={state === 'progress' || state === 'approval' ? 'status' : undefined}>{title}</span>
      <span aria-hidden="true">{open ? '⌄' : '›'}</span>
    </button>
    {open && <div className="claude-body">{children()}</div>}
  </div>
}

export const ClaudeActivity = memo(function ClaudeActivity({ group, ...context }: Context & { group: ClaudeGroup }) {
  const rows = group.claudeRows
  if (rows.length === 1) return <ToolRow row={rows[0]} {...context} />
  const entries = rows.flat()
  return <Disclosure scope={context.scope} id={'group:' + entries[0].id} title={groupTitle(entries)} state={groupState(entries)}>
    {() => rows.map(row => <ToolRow key={row[0].id} row={row} {...context} />)}
  </Disclosure>
})

function ToolRow({ row, ...context }: Context & { row: ClaudeEntry[] }) {
  const first = row[0]
  const current = row.find(e => entryState(e) === 'approval') ?? row.findLast(e => entryState(e) === 'progress') ?? row.at(-1)!
  const state = entryState(current)
  if (first.activity.question) return <QuestionHistory question={first.activity.question} pending={state === 'progress' && first.active} />
  let added = 0, deleted = 0
  if (state !== 'progress' && state !== 'approval') {
    const diffs = row.flatMap(e => displayDiff(e.activity).diffs)
    for (const file of activityDiffFiles(diffs)) for (const line of file.lines) {
      if (line.kind === 'add') added++
      if (line.kind === 'del') deleted++
    }
  }
  const title = <>{toolTitle(current.activity, state)}
    {!!added && <span className="diff-add"> +{added}</span>}
    {!!deleted && <span className="diff-del"> −{deleted}</span>}
    {state === 'failure' && <span className="chat-tool-status" data-failed="">{t('chat:claudeFailed')}</span>}
    {state === 'stopped' && <span className="chat-tool-status">{t('chat:claudeStopped')}</span>}
    {state === 'blocked' && <span className="chat-tool-status">{t('chat:claudeBlocked')}</span>}
    {state === 'rejected' && <span className="chat-tool-status">{t('chat:claudeDenied')}</span>}
  </>
  return <>
    {row.flatMap(e => e.thinking.map(m => <ClaudeThinking key={m.id} activity={m.activity!} running={e.active && m.activity?.status === 'inProgress'} onFile={context.onFile} onError={context.onError} />))}
    <Disclosure scope={context.scope} id={'row:' + first.id} title={title} state={state}>
      {() => row.map(e => <div key={e.id}>
        <ToolBody activity={e.activity} {...context} />
        <OutputImages activity={e.activity} state={entryState(e)} />
        {entryState(e) === 'stopped' && <div>{t('chat:claudeStopped')}</div>}
        {e.activity.rejection && <pre>{t('chat:claudeDeniedComment', { comment: e.activity.rejection })}</pre>}
      </div>)}
    </Disclosure>
  </>
}

function OutputImages({ activity, state }: { activity: Activity; state: ReturnType<typeof entryState> }) {
  const [viewing, setViewing] = useState<number>()
  const [broken, setBroken] = useState<number[]>([])
  const images = outputImages(activity.output)
  const name = toolTitle(activity, state)
  return <>
    {images.slice(0, 4).map((image, i) => broken.includes(i) ? null :
      <ImagePreview key={i} image={image} name={name} className="claude-image" onOpen={() => setViewing(i)} onError={() => setBroken(list => [...list, i])} />)}
    {images.length > 4 && <button type="button" className="ghost small" onClick={() => setViewing(4)}>{t('chat:claudeMoreImages', { count: images.length - 4 })}</button>}
    {viewing !== undefined && <ImageViewer images={images} start={viewing} name={name} onClose={() => setViewing(undefined)} />}
  </>
}

function ToolBody({ activity, onFile, onError }: Context & { activity: Activity }) {
  const input = fields(activity.input)
  const result = fields(activity.toolUseResult)
  const outputText = activity.output === undefined ? '' : contentText(activity.output)
  if (isShell(activity.name)) {
    const { command, scroll, code, background, empty, saved, output } = shellBody(activity)
    return <>
      {command && <div className="chat-bash-command">
        <pre className={scroll ? 'claude-long' : undefined}>{activity.name === 'PowerShell' ? '> ' : '$ '}{command}</pre>
        <CopyButton text={command} label={t('chat:copyCode')} className="chat-code-copy" />
      </div>}
      {code !== undefined && <div className="error-text">{t('chat:claudeExitCode', { code })}</div>}
      {background && <div>{t('chat:claudeRunningInBackground')}</div>}
      {empty && <div>{t('chat:claudeNoOutput')}</div>}
      {saved && <div>{saved.shown ? t('chat:claudeFirstOutput', { shown: saved.shown, total: saved.total })
        : t('chat:claudeOutputEnds', { total: saved.total })}
        <button type="button" className="ghost small" onClick={() => onFile(saved.path)}>{t('chat:claudeOpenTheFullOutput')}</button>
      </div>}
      {output && <pre aria-label={t('chat:toolResult')}>{output}</pre>}
    </>
  }
  const { diffs, split } = displayDiff(activity)
  if (split) return <>
    <div>{fileName(diffs[0].path)}</div>
    <div>{t('chat:claudeLargeDiff')}</div>
    <pre className="claude-side diff-del">{split.before}</pre>
    <pre className="claude-side diff-add">{split.after}</pre>
    {activity.status === 'failed' && <pre>{contentText(activity.output)}</pre>}
  </>
  if (diffs.length) return diffs.map((diff, i) => {
    const [{ path, lines }] = activityDiffFiles([diff])
    return <div key={i}>
      <span title={path ?? undefined}>{fileName(path ?? '')}</span>
      <CopyButton text={diff.text} label={t('chat:copyCode')} className="chat-code-copy" />
      <pre>{lines.map((line, j) => <span key={j} className={'diff-line diff-' + line.kind}>{line.text}{'\n'}</span>)}</pre>
      {activity.status === 'failed' && <pre>{contentText(activity.output)}</pre>}
    </div>
  })
  if (activity.name === 'Read' && activity.status !== 'failed') {
    const file = readBody(activity)
    return <><span title={file.path}>{fileName(file.path)}{file.start !== undefined && ':' + file.start}</span>
      {file.text && <CopyButton text={file.text} label={t('chat:copyCode')} className="chat-code-copy" />}
      {file.code && <pre>{file.code}</pre>}</>
  }
  if (activity.name === 'Grep' || activity.name === 'Glob') {
    const scope = [input.path, input.glob, input.type].map(str).filter(Boolean).join(' ')
    const paths = Array.isArray(result.filenames) && result.filenames.every(p => typeof p === 'string') ? result.filenames.join('\n') : ''
    const output = str(result.content) || paths || contentText(activity.output)
    return <>{scope && <pre className="claude-scope">{scope}</pre>}{output && <pre>{output}</pre>}</>
  }
  if (kind(activity) === 'WebSearch' || kind(activity) === 'WebFetch') {
    const { links, text } = webBody(activity)
    return <div className="claude-web">
      {kind(activity) === 'WebFetch' && activity.status === 'failed' && <div>{t('chat:claudeFetchFailed')}</div>}
      {links.map(([url, title]) => <div key={url}><ReplyLink href={url} onFile={onFile} onError={onError}>{title}</ReplyLink></div>)}
      {text && <pre>{text}</pre>}
    </div>
  }
  return <>
    {activity.input !== undefined && <pre className="claude-input" aria-label={t('chat:claudeInput')}>{contentText(activity.input)}</pre>}
    {outputText && <pre aria-label={t('chat:claudeOutput')}>{outputText}</pre>}
    {activity.toolUseResult !== undefined && <pre aria-label={t('chat:claudeRawData')}>{JSON.stringify(activity.toolUseResult, null, 2)}</pre>}
  </>
}
