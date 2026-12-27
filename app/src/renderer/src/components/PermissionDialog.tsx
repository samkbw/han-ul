import { t } from '../../../shared/i18n'
import { ClaudeQuestionCard, QuestionCard } from './QuestionCard'
import { createPortal } from 'react-dom'
import { PlanCard } from './PlanCard'
import { ElicitationCard } from './ElicitationCard'
import { PermissionDetails } from './PermissionDetails'
import type { PermissionAnswer } from '../../../main/adapters/types'
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react'
import { permissionRequester, type PermissionPopup } from '@shared/ipc-types'
import { api, errText } from '../api'
import { monaco } from '../monaco-setup'

// 탭과 미니 창의 권한 요청은 서로 다른 경로로 오지만 현재 대화의 입력 자리 하나를 쓴다.
let questionSlot: { element: HTMLDivElement; input: RefObject<HTMLTextAreaElement | null> } | null = null
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function setQuestionSlot(element: HTMLDivElement | null, input?: RefObject<HTMLTextAreaElement | null>) {
  questionSlot = element && input ? { element, input } : null
  listeners.forEach(listener => listener())
}

export function PermissionDialog({ inline = false, request: tabRequest, visible = true }: { inline?: boolean; request?: PermissionPopup | null; visible?: boolean }) {
  const [legacyRequest, setRequest] = useState<PermissionPopup | null>(null)
  const tabControlled = tabRequest !== undefined
  const inlineCard = inline || tabControlled
  const request = tabControlled ? tabRequest : legacyRequest
  const slot = useSyncExternalStore(subscribe, () => questionSlot)
  const question = request?.provider === 'claude' && request.card?.type === 'question' ? request.card : null
  const [error, setError] = useState('')
  useEffect(() => {
    if (tabControlled) return
    let alive = true
    let changed = false
    const off = api.onPermission(value => { changed = true; setRequest(value); setError('') })
    void api.invoke('permission.current').then(value => { if (alive && !changed) setRequest(value) }).catch(e => { if (alive) setError(errText(e)) })
    return () => { alive = false; off() }
  }, [tabControlled])
  useEffect(() => {
    let alive = true
    if (!request || request.tool === 'Read' || request.kind === 'mcp') return
    const started = performance.now()
    console.info('[권한] 열린 파일 확인 시작', request.id)
    const normalize = (value: string) => value.replaceAll('\\', '/').toLowerCase()
    const raw = request.raw as { input?: { file_path?: string; path?: string }; path?: string; file_path?: string; changes?: Record<string, unknown> | { path: string }[] } | null
    const paths = [raw?.input?.file_path, raw?.input?.path, raw?.path, raw?.file_path,
      ...(Array.isArray(raw?.changes) ? raw.changes.map(c => c.path) : Object.keys(raw?.changes ?? {}))]
      .filter((p): p is string => typeof p === 'string').map(normalize)
    const report = async () => {
      const files = await Promise.all(monaco.editor.getModels().map(async model => {
        const [, projectId, , ...parts] = model.uri.path.split('/')
        const path = parts.join('/')
        if (model.uri.scheme !== 'file' || !projectId || !path) return null
        const rel = normalize(path)
        if (!paths.some(p => p === rel || p.endsWith('/' + rel))
          && !(request.kind === 'command' && normalize(request.detail).includes(rel))) return null
        let dirty = true
        try { dirty = (await api.invoke('fs.read', projectId, path, true)).text !== model.getValue() } catch { /* 삭제된 열린 파일도 표시한다. */ }
        return { projectId, path, dirty }
      }))
      if (alive) await api.invoke('editor.files', files.filter(f => f !== null))
      console.info(`[권한] 열린 파일 확인 완료 ${Math.round(performance.now() - started)}ms`)
    }
    void report().catch(e => { console.warn(`[권한] 열린 파일 확인 오류 ${Math.round(performance.now() - started)}ms`, e); if (alive) setError(errText(e)) })
    return () => { alive = false }
  }, [request?.id, request?.tool, request?.kind, request?.detail, JSON.stringify(request?.raw)])
  const answer = async (choice: PermissionAnswer) => {
    if (!request) return
    try { await api.invoke('permission.answer', request.id, choice) } catch (e) { setError(errText(e)) }
  }
  useEffect(() => {
    if (!request || tabControlled || question) return
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') void answer('deny') }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [request, tabControlled, question])
  if (!request) return null
  if (question) {
    const card = <ClaudeQuestionCard key={request.id} questions={question.questions} initialAnswers={question.answers}
      onAnswer={answer} visible={visible} error={error} composer={slot?.input} />
    return slot ? createPortal(card, slot.element) : <div className={inlineCard ? 'mini-permission' : 'modal-backdrop'}>{card}</div>
  }
  const titleId = tabControlled ? 'tab-permission-title' : 'permission-title'
  // 꼭 답해야 하는 창이라 바깥을 눌러도 답하지 않는다(Esc는 거부)
  return <div className={inlineCard ? 'mini-permission' : 'modal-backdrop'}>
    <div className="modal permission-modal" role="dialog" aria-modal={inlineCard ? undefined : true} aria-labelledby={titleId}
      onClick={e => e.stopPropagation()} onKeyDown={tabControlled ? event => {
        if (event.key === 'Escape') { event.stopPropagation(); void answer('deny') }
      } : undefined}>
      <h3 id={titleId}>{t(request.card?.type === 'question' ? 'chat:requestQuestion' : request.card?.type === 'plan' ? 'chat:requestPlan' : request.card?.type === 'elicitation' ? 'chat:requestInput' : 'chat:requestPermission', { provider: request.provider === 'claude' ? 'Claude' : 'Codex' })}</h3>
      <p>{permissionRequester(request)}</p>
      {request.warning && <p role="alert" className="permission-warning">{request.warning}</p>}
      {request.openFiles?.map(file => <p key={file.path} role="alert" className="permission-warning">
        {file.path}: {file.dirty ? t('chat:fileOpenDirty') : t('chat:fileOpen')}
      </p>)}
      {request.card?.type === 'question' && <QuestionCard key={`question-${request.id}`} provider={request.provider} questions={request.card.questions} onAnswer={answer} />}
      {request.card?.type === 'plan' && <PlanCard key={`plan-${request.id}`} input={request.card.input} onAnswer={answer} />}
      {request.card?.type === 'elicitation' && <ElicitationCard key={`elicitation-${request.id}`} card={request.card} onAnswer={answer} />}
      {!request.card && <PermissionDetails request={request} />}
      <details key={`details-${request.id}`}><summary>{t('chat:details')}</summary><pre>{request.tool}{'\n'}{JSON.stringify(request.raw, null, 2)}</pre></details>
      {error && <p role="alert">{error}</p>}
      {!request.card && <div className="dialog-actions">
        <button key={request.id} autoFocus={!tabControlled} onClick={() => void answer('deny')}>{t('chat:deny')}</button>
        <button onClick={() => void answer('allow')}>{t('chat:allow')}</button>
        <>{request.canAlwaysAllow && <button onClick={() => void answer('always')}>{t('chat:alwaysAllow')}</button>}</>
        <button aria-label={t('chat:closePermission')} onClick={() => void answer('deny')}>{t('common:close')}</button>
      </div>}
    </div>
  </div>
}
