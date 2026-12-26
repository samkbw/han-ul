import { returnAction, type CliState } from './cliClose'
import { confirmDialog } from './confirm'

export async function closeConversationTab(tabId: string, active: boolean, terminalIds: readonly string[],
  cliState: (id: string) => Promise<CliState>, close: (id: string) => Promise<boolean>): Promise<void> {
  const started = performance.now()
  console.info(`[대화 탭] 닫기 시작 id=${tabId}`)
  const needsConfirmation = active || (await Promise.all(terminalIds.map(cliState))).some(state => returnAction(state) === 'ask')
  if (needsConfirmation && !await confirmDialog({ title: '실행 중입니다. 닫을까요?', confirmLabel: '닫기' })) {
    console.info(`[대화 탭] 닫기 취소 id=${tabId} ${Math.round(performance.now() - started)}ms`)
    return
  }
  const closed = await close(tabId)
  console.info(`[대화 탭] 닫기 ${closed ? '완료' : '미적용'} id=${tabId} ${Math.round(performance.now() - started)}ms`)
}
