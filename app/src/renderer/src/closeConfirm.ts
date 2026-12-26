import { confirmDialog } from './confirm'

export async function requestClose(pending: { current: boolean }, needsConfirmation: boolean, close: () => void): Promise<void> {
  if (pending.current) return
  pending.current = true
  try {
    if (needsConfirmation && !await confirmDialog({
      title: '저장하지 않은 변경 내용',
      message: '변경 내용을 저장하지 않고 닫을까요?',
      confirmLabel: '닫기',
      cancelLabel: '계속 작성',
      defaultFocus: 'cancel',
    })) return
    close()
  } finally {
    pending.current = false
  }
}
