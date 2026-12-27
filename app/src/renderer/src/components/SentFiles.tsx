import { t } from '../../../shared/i18n'
import { useEffect, useRef, useState } from 'react'
import { presentationFiles, sentFileName, sentImageType } from '@shared/sentFiles'
import { api, errText } from '../api'
import './SentFiles.css'

interface FileContext {
  conversationId: string
  messageId: string
  taskId?: string
  onError: (message: string) => void
}

export function SentFiles({ files, ...context }: FileContext & { files: NonNullable<ReturnType<typeof presentationFiles>> }) {
  return <section className="sent-files result-files fade-in" aria-label={t('chat:receivedFiles')}>
    {files.caption && <p className="sent-files-caption">{files.caption}</p>}
    {files.paths.map(file => <SentFile key={file} {...context} file={file} inline={files.inline && !!sentImageType(file)} />)}
  </section>
}

function SentFile({ conversationId, messageId, taskId, onError, file, inline }: FileContext & { file: string; inline: boolean }) {
  const [image, setImage] = useState<string>()
  const name = sentFileName(file)
  useEffect(() => {
    let current = true
    setImage(undefined)
    if (inline) void api.invoke('result.sentFile', conversationId, messageId, file, 'image', taskId)
      .then(source => { if (current) setImage(source) }, () => { /* 파일을 열 수 있는 카드는 유지한다. */ })
    return () => { current = false }
  }, [conversationId, messageId, file, taskId, inline])

  const run = (action: 'open' | 'show') =>
    void api.invoke('result.sentFile', conversationId, messageId, file, action, taskId).catch(error => onError(errText(error)))

  return <div className="sent-file">
    {image && <ImagePreview image={image} name={name} onError={() => setImage(undefined)} />}
    <div className="sent-file-card">
      <span className="result-file-name" title={file}>{name}</span>
      <button type="button" className="small" onClick={() => run('open')}>{t('chat:open')}</button>
      <button type="button" className="small" onClick={() => run('show')}>{t('chat:showInFolder')}</button>
    </div>
  </div>
}

export function ImagePreview({ image, name, onError, className = 'sent-file-preview' }: {
  image: string; name: string; onError: () => void; className?: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  return <>
    <button type="button" className={className} aria-label={t('chat:enlarge', { name })} onClick={() => dialog.current?.showModal()}>
      <img src={image} alt={name} onError={onError} />
    </button>
    <dialog ref={dialog} className="sent-file-dialog" aria-label={name} onClick={event => { if (event.target === event.currentTarget) dialog.current?.close() }}>
      <button type="button" className="icon-btn sent-file-close" aria-label={t('common:close')} title={t('chat:closeEsc')} autoFocus onClick={() => dialog.current?.close()}>×</button>
      <img src={image} alt={name} />
    </dialog>
  </>
}
