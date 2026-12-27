import { t } from '../../../shared/i18n'
import { useContext, useState } from 'react'
import type { ResultFile } from '@shared/ipc-types'
import { api, baseName, errText } from '../api'
import { ResultDiff } from '../follow/diffTabs'

const LABEL = { get create() { return t('chat:fileCreated') }, get edit() { return t('chat:fileEdited') }, get delete() { return t('chat:fileDeleted') } } as const
const SHOWN = 5

/** 답 아래에 붙는 작은 카드: 이번 답에서 만들거나 고친 파일과 열기·저장·폴더 보기 */
export function ResultFiles({ conversationId, files, onError, onOpen }: { conversationId: string; files: ResultFile[]; onError: (message: string) => void; onOpen?: (file: string) => void }) {
  const [all, setAll] = useState(false)
  const openDiff = useContext(ResultDiff)
  const run = (work: Promise<unknown>) => { onError(''); void work.catch(e => onError(errText(e))) }
  const shown = all ? files : files.slice(0, SHOWN)
  return <div className="result-files fade-in" aria-label={t('chat:changedFileList')}>
    {shown.map(file => {
      const name = <><strong>{baseName(file.path)}</strong> <span className="muted">{file.path}</span></>
      return <div className="result-file" key={file.path}>
      <span className="result-file-label">{LABEL[file.change]}</span>
      {openDiff ? <button type="button" className="result-file-name" title={t('chat:openDiff', { path: file.path })} onClick={() => openDiff(conversationId, file.path)}>{name}</button>
        : <span className="result-file-name" title={file.path}>{name}</span>}
      {file.change !== 'delete' && <span className="result-file-actions">
        <button className="small" onClick={() => onOpen ? onOpen(file.path) : run(api.invoke('result.open', conversationId, file.path))}>{t('chat:openFile')}</button>
        <button className="small" onClick={() => run(api.invoke('result.saveAs', conversationId, file.path))}>{t('chat:saveAs')}</button>
        <button className="small" onClick={() => run(api.invoke('result.show', conversationId, file.path))}>{t('chat:showInFolder')}</button>
      </span>}
    </div> })}
    {files.length > SHOWN && <button className="small" onClick={() => setAll(!all)}>{all ? t('common:collapse') : t('chat:moreFiles', { total: files.length - SHOWN })}</button>}
  </div>
}
