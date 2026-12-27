import { t } from '../../shared/i18n'
import { confirmDialog } from './confirm'

export async function requestClose(pending: { current: boolean }, needsConfirmation: boolean, close: () => void): Promise<void> {
  if (pending.current) return
  pending.current = true
  try {
    if (needsConfirmation && !await confirmDialog({
      title: t('common:unsavedChanges'),
      message: t('common:closeWithoutSaving'),
      confirmLabel: t('common:close'),
      cancelLabel: t('common:keepEditing'),
      defaultFocus: 'cancel',
    })) return
    close()
  } finally {
    pending.current = false
  }
}
