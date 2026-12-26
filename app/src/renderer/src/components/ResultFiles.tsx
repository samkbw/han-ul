import { useContext, useState } from 'react'
import type { ResultFile } from '@shared/ipc-types'
import { api, baseName, errText } from '../api'
import { ResultDiff } from '../follow/diffTabs'

const LABEL = { create: '새 파일', edit: '고침', delete: '지움' } as const
const SHOWN = 5

/** 답 아래에 붙는 작은 카드: 이번 답에서 만들거나 고친 파일과 열기·저장·폴더 보기 */
export function ResultFiles({ conversationId, files, onError, onOpen }: { conversationId: string; files: ResultFile[]; onError: (message: string) => void; onOpen?: (file: string) => void }) {
  const [all, setAll] = useState(false)
  const openDiff = useContext(ResultDiff)
  const run = (work: Promise<unknown>) => { onError(''); void work.catch(e => onError(errText(e))) }
  const shown = all ? files : files.slice(0, SHOWN)
  return <div className="result-files fade-in" aria-label="바뀐 파일">
    {shown.map(file => {
      const name = <><strong>{baseName(file.path)}</strong> <span className="muted">{file.path}</span></>
      return <div className="result-file" key={file.path}>
      <span className="result-file-label">{LABEL[file.change]}</span>
      {openDiff ? <button type="button" className="result-file-name" title={`Diff 열기 · ${file.path}`} onClick={() => openDiff(conversationId, file.path)}>{name}</button>
        : <span className="result-file-name" title={file.path}>{name}</span>}
      {file.change !== 'delete' && <span className="result-file-actions">
        <button className="small" onClick={() => onOpen ? onOpen(file.path) : run(api.invoke('result.open', conversationId, file.path))}>파일 열기</button>
        <button className="small" onClick={() => run(api.invoke('result.saveAs', conversationId, file.path))}>다른 곳에 저장</button>
        <button className="small" onClick={() => run(api.invoke('result.show', conversationId, file.path))}>폴더에서 보기</button>
      </span>}
    </div> })}
    {files.length > SHOWN && <button className="small" onClick={() => setAll(!all)}>{all ? '접기' : `${files.length - SHOWN}개 더`}</button>}
  </div>
}
