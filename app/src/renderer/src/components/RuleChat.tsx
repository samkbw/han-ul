import { DialogHead } from './DialogHead'
import { useEffect, useRef, useState } from 'react'
import { applyTranscriptEvent } from '../../../shared/ipc-types'
import type { Conversation, IpcChannels, Message, Provider } from '@shared/ipc-types'
import { api, errText } from '../api'
import { confirmDialog } from '../confirm'
import { useBackdropDismiss } from '../useBackdropDismiss'

type Pair = ReturnType<IpcChannels['rules.project']>
type WorkerDraft = NonNullable<ReturnType<IpcChannels['rules.draftWorker']>['proposed']>
type Proposal = { kind: 'shared'; body: string; expected: Pair['texts'] & { legacy: string }; merging: boolean }
  | { kind: 'team'; current: WorkerDraft; proposed: WorkerDraft }

type ApplyWorker = (proposed: WorkerDraft, current: WorkerDraft) => Promise<boolean>
type RuleChatTarget = { projectId: string | null; merging: boolean; onApplied: () => Promise<void>; onApplyWorker?: never }
  | { projectId: null; merging: false; onApplyWorker: ApplyWorker; onApplied?: never }

/** initialInput: 입력창에 미리 채울 글(보내기는 사용자가 직접) */
export function RuleChat({ title, projectId, merging, initialInput = '', onApplied, onApplyWorker, onClose }: RuleChatTarget & {
  title: string; initialInput?: string; onClose: () => void
}) {
  const [provider, setProvider] = useState<Provider>('claude')
  const [session, setSession] = useState<Conversation | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [streamed, setStreamed] = useState<Message[]>([])
  const [input, setInput] = useState(initialInput)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const composing = useRef(false)
  const dismiss = useBackdropDismiss(onClose, { disabled: busy })
  const activeChat = useRef<{ id: string; provider: Provider } | null>(null)
  const sentRules = useRef<string | null>(null)

  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight
  }, [messages, pending, streamed])

  useEffect(() => {
    return api.onChatEvent(({ conversationId, event }) => {
      const target = activeChat.current
      if (!target || target.id !== conversationId) return
      if (event.t === 'error') setError(event.message)
      if (event.t === 'text' || event.t === 'reply') {
        setStreamed(previous => applyTranscriptEvent(previous, event, null, target.provider))
      }
    })
  }, [])

  const send = async () => {
    const request = input.trim()
    if (!request || busy) return
    const previousUsers = new Set(messages.filter(message => message.role === 'user').flatMap(message => [message.id, ...message.sourceIds ?? []]))
    setBusy(true); setPending(request); setInput(''); setError(''); setProposal(null)
    try {
      if (onApplyWorker) {
        const history = messages.flatMap(({ role, text }) => role === 'user' || role === 'lead' ? [{ role, text }] : [])
        const { reply, current, proposed, draftError } = await api.invoke('rules.draftWorker', provider, history, request)
        const message = (role: 'user' | 'lead', text: string): Message => ({
          id: crypto.randomUUID(), role, text, kind: null, accountId: null, provider, createdAt: Date.now()
        })
        const turn = [message('user', request), message('lead', reply)]
        setMessages(previous => [...previous, ...turn])
        if (draftError) setError(draftError)
        if (proposed && (proposed.leadMarginPercent !== current.leadMarginPercent ||
          proposed.teammateStopPercent !== current.teammateStopPercent ||
          proposed.weeklyWarnPercent !== current.weeklyWarnPercent ||
          proposed.freeAccountsFirst !== current.freeAccountsFirst || proposed.unlimitedAccountsFirst !== current.unlimitedAccountsFirst || proposed.body !== current.body)) {
          setProposal({ kind: 'team', current, proposed })
        }
        return
      }
      const pair = await api.invoke('rules.reviewPair', projectId)
      if (pair.override) throw new Error('우선 적용 규칙 파일(AGENTS.override.md)이 있어 이 화면에서 공용 규칙을 수정할 수 없습니다.')
      const currentRules = JSON.stringify({ scope: title, claude: pair.texts.claude, codex: pair.texts.codex, legacy: pair.legacy })
      const chat = session ?? await api.invoke('rules.startChat', projectId, provider)
      setSession(chat)
      activeChat.current = { id: chat.id, provider }
      const context = [
        'Help the user edit shared rules. Only propose changes in this session. The user applies the draft through Han-ul; do not edit files.',
        'Explain overlaps and conflicts and ask about unresolved choices. When there is a complete draft, put the entire shared AGENTS.md in one fenced code block tagged hanul-rules.',
        'Use the latest rule source below if it has changed; earlier drafts do not replace it.',
        currentRules,
        'User request:'
      ].join('\n')
      const snapshot = await api.invoke('rules.sendChat', chat.id, session && sentRules.current === currentRules ? request : context + '\n' + request)
      setMessages(snapshot.messages)
      const lastUser = snapshot.messages.findLastIndex(message => message.role === 'user' &&
        !previousUsers.has(message.id) && !message.sourceIds?.some(id => previousUsers.has(id)))
      if (lastUser < 0) throw new Error('이번 검토의 사용자 메시지를 확인하지 못했습니다.')
      sentRules.current = currentRules
      const reply = snapshot.messages.slice(lastUser + 1).findLast(message => message.role === 'lead')
      const body = reply?.text.match(/\x60{3}hanul-rules\s*\r?\n([\s\S]*?)\r?\n\x60{3}/)?.[1]?.trim()
      if (body) setProposal({ kind: 'shared', body, expected: { ...pair.texts, legacy: pair.legacy }, merging: pair.merging })
    } catch (cause) { setInput(request); setError(errText(cause)) }
    finally { activeChat.current = null; setStreamed([]); setPending(''); setBusy(false) }
  }

  const apply = async () => {
    if (busy || !proposal) return
    setBusy(true); setError('')
    try {
      if (proposal.kind === 'team') {
        if (!(await onApplyWorker?.(proposal.proposed, proposal.current))) return
      } else {
        if (proposal.merging && !(await confirmDialog({ title: '공용으로 합치기', message: `${title}을(를) Claude·Codex 공용으로 합칠까요?`, confirmLabel: '합치기' }))) return
        await api.invoke('rules.applyShared', projectId, proposal.body, proposal.merging, proposal.expected)
        await onApplied?.()
      }
      onClose()
    } catch (cause) { setError(errText(cause)) } finally { setBusy(false) }
  }

  const heading = merging ? '규칙 합치기' : '규칙 수정'
  const firstUser = messages.find(message => message.role === 'user')
  const replyView = (message: Message) => {
    const reply = message.text.replace(/\x60{3}hanul-rules\s*\r?\n[\s\S]*?(?:\r?\n\x60{3}|$)/g, '').trim()
    return reply && <article key={message.id} className="chat-message ai lead">
      <div className="msg-who">{provider === 'claude' ? 'Claude' : 'Codex'}</div>
      <div className="plain">{reply}</div>
    </article>
  }
  return <div className="rule-chat-overlay" {...dismiss.backdrop}>
    <section className="modal rule-chat" role="dialog" aria-modal="true" aria-label={`${title} · ${heading}`}>
      <DialogHead onClose={onClose} disabled={busy}><div><h3>{heading}</h3><p>적용 범위 · {title}</p></div></DialogHead>
      {!session && !(onApplyWorker && messages.length) && <label>대화할 AI <select value={provider} disabled={busy} onChange={event => setProvider(event.target.value as Provider)}>
        <option value="claude">Claude</option><option value="codex">Codex</option>
      </select></label>}
      <div className="rule-chat-messages" role="log" aria-label="규칙 대화" ref={transcript}>
        {messages.map(message => {
          if (message.role === 'user') {
            const prefix = '\nUser request:\n'
            const end = !onApplyWorker && message === firstUser ? message.text.indexOf(prefix) : -1
            return <article key={message.id} className="chat-message user" aria-label="나">
              <div className="bubble">{end < 0 ? message.text : message.text.slice(end + prefix.length)}</div>
            </article>
          }
          return message.role === 'lead' ? replyView(message) : null
        })}
        {pending && <article className="chat-message user" aria-label="나"><div className="bubble">{pending}</div></article>}
        {streamed.map(replyView)}
      </div>
      <form className="composer" onSubmit={event => { event.preventDefault(); if (!composing.current) void send() }}>
        <textarea aria-label="규칙 대화 메시지" placeholder="바꾸고 싶은 규칙을 말해 주세요" value={input} readOnly={busy}
          onChange={event => setInput(event.target.value)}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
            event.preventDefault()
            void send()
          }} />
        <div className="composer-row rule-chat-controls">
          <span role="status" className="muted">{pending ? '답변을 기다리는 중…' : busy ? '규칙 적용 중…' : '입력 가능'}</span>
          <button type="submit" className="primary" disabled={busy || !input.trim()}>보내기</button>
        </div>
      </form>
      {proposal && <div><h4>규칙 초안</h4>
        {proposal.kind === 'team' ? <>
          <p>리드 배정 기준 (팀원보다 더 남은 양, %p) · {proposal.current.leadMarginPercent} → {proposal.proposed.leadMarginPercent}</p>
          <p>팀원 배정 중단 기준 (사용량 중 하나라도, %) · {proposal.current.teammateStopPercent} → {proposal.proposed.teammateStopPercent}</p>
          <p>7일 사용량 경고 기준 (%) · {proposal.current.weeklyWarnPercent} → {proposal.proposed.weeklyWarnPercent}</p>
          <p>무료 계정 먼저 쓰기 · {proposal.current.freeAccountsFirst ? '켬' : '끔'} → {proposal.proposed.freeAccountsFirst ? '켬' : '끔'}</p>
          <p>한도 없는 계정 먼저 쓰기 · {proposal.current.unlimitedAccountsFirst ? '켬' : '끔'} → {proposal.proposed.unlimitedAccountsFirst ? '켬' : '끔'}</p>
          {proposal.current.body !== proposal.proposed.body && <div className="rule-draft-compare">
            <div><h5>현재 본문</h5><pre className="rules-file-preview">{proposal.current.body || '본문 없음'}</pre></div>
            <div><h5>저장할 본문</h5><pre className="rules-file-preview">{proposal.proposed.body || '본문 없음'}</pre></div>
          </div>}
        </> : <pre className="rules-file-preview">{proposal.body}</pre>}
        <button className="primary" disabled={busy} onClick={() => void apply()}>
          {proposal.kind === 'team' ? '팀원 규칙에 적용' : projectId === null ? '전역 규칙에 적용' : '이 프로젝트 규칙에 적용'}
        </button>
      </div>}
      {error && <p role="alert" className="error-text">{error}</p>}
    </section>
  </div>
}
