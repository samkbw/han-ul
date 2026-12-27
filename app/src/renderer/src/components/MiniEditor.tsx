// 미니 모드의 작은 편집 창: 같은 편집기(EditorArea)를 아래에서 올라오는 판에 띄운다
import { t as translate } from '../../../shared/i18n'
import type { useEditorTabs } from '../useEditorTabs'
import { api, errText } from '../api'
import { EditorArea } from './EditorArea'

type Tabs = Omit<ReturnType<typeof useEditorTabs>, 'open'>

export function MiniEditor({ t, onClose, onError }: { t: Tabs; onClose: () => void; onError: (m: string) => void }) {
  const active = t.tabs.find(x => x.id === t.activeId) ?? null
  return <div className="mini-editor sheet-in" role="dialog" aria-label={translate('workspace:editFile')}>
    <div className="mini-editor-bar">
      <span className="mini-editor-name mono" title={active?.relPath}>{active ? `${active.name}${active.dirty ? ' ●' : ''}` : translate('workspace:noOpenFile')}</span>
      <button className="small primary" disabled={!active?.dirty} onClick={() => active && void t.save(active.id)}>{translate('common:save')}</button>
      <button className="small" disabled={!active} onClick={() => active && void api.invoke('fs.openExternal', active.projectId, active.relPath, active.outside).catch(e => onError(errText(e)))}>{translate('workspace:openInDefaultProgram')}</button>
      <button className="icon-btn" title={translate('workspace:closeEditorHint')} aria-label={translate('workspace:closeEditor')} onClick={onClose}>×</button>
    </div>
    <EditorArea t={t} />
  </div>
}
