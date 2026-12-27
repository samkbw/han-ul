import './monaco-setup'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { SettingsWindow } from './components/SettingsWindow'
import './bookmarkTabs.css'
import { watchLongTasks, watchMemory, watchSlowFrames } from './diagnostics/longTasks'
import { monaco } from './monaco-setup'
import { startShortcuts } from './shortcuts'

import { api } from './api'
import { startRenderer } from './i18n'

// 창 종류: ?view=settings 설정 창. 나머지(미니·본창·방 창)는 배정(window.assignment)을 받은 뒤 그린다(미리 만들어 둔 창은 꺼낼 때 배정됨)
const view = new URLSearchParams(window.location.search).get('view')

void startRenderer(() => {
  startShortcuts()
  watchLongTasks()
  watchSlowFrames()
  watchMemory(() => monaco.editor.getModels().length)

  const root = createRoot(document.getElementById('root')!)
  if (view === 'settings') root.render(<StrictMode><SettingsWindow /></StrictMode>)
  else {
    const started = performance.now()
    void api.windowAssignment().then(assignment => {
      console.info(`[창] 배정 받음 ${assignment.kind}${assignment.room ? ` room=${assignment.room}` : ''} 기다림 ${Math.round(performance.now() - started)}ms`)
      root.render(<StrictMode><App roomOnly={assignment.room} /></StrictMode>)
    }).catch(e => console.error(`[창] 배정 받기 오류: ${e instanceof Error ? e.message : String(e)}`))
  }
})
