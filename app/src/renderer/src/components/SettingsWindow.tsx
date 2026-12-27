// 설정 창(미니 창의 ⚙·트레이 "설정"): 설정 판만 창 가득 보인다. 닫으면 창을 닫는다
import { t } from '../../../shared/i18n'
import { useEffect, useState } from 'react'
import { api, errText } from '../api'
import type { IpcChannels } from '@shared/ipc-types'
import { pickLead } from '../uiLogic'
import { useTheme } from '../theme'
import { AccountsSettings } from './AccountsSettings'
import { ConfirmDialog } from './ConfirmDialog'
import { FrameHeader } from './Header'

export function SettingsWindow() {
  useTheme()
  const [projectId, setProjectId] = useState<string>()
  useEffect(() => {
    const started = performance.now()
    void api.invoke('basic.workspace').then(w => { setProjectId(w.projectId); console.info(`[설정] 설정 창 준비 ${Math.round(performance.now() - started)}ms`) })
      .catch(e => console.error(`[설정] 작업 폴더 읽기 오류: ${errText(e)}`))
  }, [])
  const [teamTarget, setTeamTarget] = useState<Parameters<IpcChannels['team.mode']>[0]>()
  useEffect(() => {
    let request = 0
    const refreshTarget = async () => {
      const current = ++request
      try {
        const target = await api.invoke('window.settingsTeamTarget')
        const lead = target?.conversationId || target?.provider ? null : pickLead(...await Promise.all([api.invoke('ai.status'), api.invoke('basic.lastLead')]))
        if (current === request) setTeamTarget(lead ? { provider: lead.provider } : target)
      } catch (e) { console.error(`[설정] 대화 읽기 오류: ${errText(e)}`) }
    }
    void refreshTarget()
    const onFocus = () => void refreshTarget()
    window.addEventListener('focus', onFocus)
    const unsubscribe = api.onChatEvent(({ event }) => {
      if (event.t === 'rekeyed') void refreshTarget()
    })
    return () => { request++; unsubscribe(); window.removeEventListener('focus', onFocus) }
  }, [])
  const close = () => { console.info('[설정] 설정 창 닫기'); void api.invoke('window.control', 'close') }
  return <div className="app basic settings-window">
    <FrameHeader title={t('settings:windowTitle')} />
    <AccountsSettings project={null} advanced={false} mcpProjectId={projectId} onClose={close}
      teamTarget={teamTarget} />
    <ConfirmDialog />
  </div>
}
