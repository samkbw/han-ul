// 저장 안 한 탭을 닫을 때 묻는 창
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
          <b>{tab.name}</b> 파일에 저장하지 않은 내용이 있습니다.
        </p>
        <div className="modal-buttons">
          <button className="primary" autoFocus onClick={() => onChoose('save')}>
            저장
          </button>
          <button onClick={() => onChoose('discard')}>저장 안 함</button>
          <button onClick={() => onChoose('cancel')}>취소</button>
        </div>
      </div>
    </div>
  )
}
