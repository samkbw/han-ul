// 저장 안 한 탭을 닫을 때 묻는 창
import { t } from '../../../shared/i18n'
import { Trans } from 'react-i18next'
import { useEffect } from 'react'
import type { CloseChoice, Tab } from '../useEditorTabs'

export function CloseDialog({ tab, onChoose }: { tab: Tab; onChoose: (c: CloseChoice) => void }) {
  useEffect(() => {
    const h = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onChoose('cancel')
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onChoose])

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true">
        <p>
          <Trans ns="workspace" i18nKey="unsavedFile" values={{ name: tab.name }} components={{ b: <b /> }} />
        </p>
        <div className="modal-buttons">
          <button className="primary" autoFocus onClick={() => onChoose('save')}>
            {t('common:save')}
          </button>
          <button onClick={() => onChoose('discard')}>{t('workspace:dontSave')}</button>
          <button onClick={() => onChoose('cancel')}>{t('common:cancel')}</button>
        </div>
      </div>
    </div>
  )
}
