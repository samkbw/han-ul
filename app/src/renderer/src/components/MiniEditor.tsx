// 미니 모드의 작은 편집 창: 같은 편집기(EditorArea)를 아래에서 올라오는 판에 띄운다
import type { useEditorTabs } from '../useEditorTabs'
import { api, errText } from '../api'
import { EditorArea } from './EditorArea'

type Tabs = Omit<ReturnType<typeof useEditorTabs>, 'open'>

export function MiniEditor({ t, onClose, onError }: { t: Tabs; onClose: () => void; onError: (m: string) => void }) {
  const active = t.tabs.find(x => x.id === t.activeId) ?? null
  return <div className="mini-editor sheet-in" role="dialog" aria-label="파일 편집">
    <div className="mini-editor-bar">
      <span className="mini-editor-name mono" title={active?.relPath}>{active ? `${active.name}${active.dirty ? ' ●' : ''}` : '열린 파일 없음'}</span>
      <button className="small primary" disabled={!active?.dirty} onClick={() => active && void t.save(active.id)}>저장</button>
      <button className="small" disabled={!active} onClick={() => active && void api.invoke('fs.openExternal', active.projectId, active.relPath, active.outside).catch(e => onError(errText(e)))}>기본 프로그램으로 열기</button>
      <button className="icon-btn" title="편집 창 닫기(열린 파일은 유지)" aria-label="편집 창 닫기" onClick={onClose}>×</button>
    </div>
    <EditorArea t={t} />
  </div>
}
