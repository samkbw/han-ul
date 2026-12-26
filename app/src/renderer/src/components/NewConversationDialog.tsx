// 새 대화: 리드 AI·모델 고르기 (미니·일반 모드 공통)
import { useEffect, useRef, useState } from 'react'
import type { Conversation, Provider } from '@shared/ipc-types'
import { api, errText } from '../api'
import { ModelSelect } from './ModelSelect'

import { useProviderStatuses } from '../useProviderStatus'
import { useBackdropDismiss } from '../useBackdropDismiss'

export function NewConversationDialog({ projectId, onCreated, onClose, onError }: { projectId: string; onCreated: (c: Conversation) => void; onClose: () => void; onError: (msg: string) => void }) {
  const statuses = useProviderStatuses()
  const [provider, setProvider] = useState<Provider>('claude')
  const [model, setModel] = useState('default')
  const draftId = useRef<string | undefined>(undefined)
  const [settingsReady, setSettingsReady] = useState(false)
  const [creating, setCreating] = useState(false)
  const dismiss = useBackdropDismiss(onClose, { confirmTyped: false })
  const ready = statuses?.some(s => s.provider === provider && s.installed && s.login === 'ok')
  useEffect(() => {
    draftId.current = undefined
    setSettingsReady(false)
    if (!ready) return
    let alive = true
    let id: string | undefined
    const refresh = () => { if (id) void api.invoke('draft.settings', id).then(value => { if (alive) { setModel(value.model); setSettingsReady(true) } }).catch(e => alive && onError(errText(e))) }
    void api.invoke('draft.prestart', projectId, provider, 'default').then(async draft => {
      id = draft.draftId
      if (!alive) { await api.invoke('draft.stop', id); return }
      draftId.current = id
      refresh()
    }).catch(e => alive && onError(errText(e)))
    window.addEventListener('focus', refresh)
    return () => { alive = false; window.removeEventListener('focus', refresh); if (id) void api.invoke('draft.stop', id) }
  }, [projectId, provider, ready])
  const changeModel = (value: string) => {
    if (draftId.current) void api.invoke('draft.settings', draftId.current, 'model', value).then(settings => setModel(settings.model)).catch(e => onError(errText(e)))
  }
  const create = async () => {
    if (creating) return
    setCreating(true)
    try { onCreated(await api.invoke('conversations.create', projectId, '새 대화', provider, 'default', draftId.current)); onClose() }
    catch (e) { onError(`대화를 만들지 못했습니다: ${errText(e)}`) }
    finally { setCreating(false) }
  }
  return <div className="modal-backdrop" {...dismiss.backdrop}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="new-conversation-title">
    <h3 id="new-conversation-title">리드 AI 선택</h3>
    {!statuses && <div className="skeleton-lines"><span /><span /></div>}
    {statuses?.map(status => <label className="choice provider-choice" key={status.provider}>
      <input type="radio" name="provider" autoFocus={provider === status.provider} checked={provider === status.provider} onChange={() => { setProvider(status.provider); setModel('default') }} />
      <span><strong>{status.provider === 'claude' ? 'Claude' : 'Codex'}</strong> <span className="muted">{status.checking ? '확인 중…' : !status.installed ? '설치되어 있지 않습니다.' : status.login !== 'ok' ? '로그인되어 있지 않습니다. 설정 › 계정에서 로그인해 주세요.' : '로그인됨'}</span></span>
    </label>)}
    {ready && <label className="field"><span>모델</span><ModelSelect provider={provider} value={model} onChange={changeModel} disabled={!settingsReady} /></label>}
    <div className="dialog-actions"><button onClick={onClose}>취소</button>
      <button className="primary" disabled={creating || !ready} onClick={() => void create()}>대화 만들기</button></div>
  </div></div>
}
