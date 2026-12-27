import { t } from '../../../shared/i18n'
import type { ReactNode } from 'react'

// 닫을 수 있는 팝업의 머리줄: 왼쪽 제목, 오른쪽 위 X
export function DialogHead({ children, onClose, disabled }: { children: ReactNode; onClose: () => void; disabled?: boolean }) {
  return <div className="dialog-head">{children}
    <button type="button" className="icon-btn" aria-label={t('common:close')} title={t('workspace:closeEsc')} disabled={disabled} onClick={onClose}>×</button></div>
}
