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

/** onOpen이 있으면 확대 보기는 부른 쪽이 연다(여러 장을 넘겨 볼 때) */
export function ImagePreview({ image, name, onError, onOpen, className = 'sent-file-preview' }: {
  image: string; name: string; onError: () => void; onOpen?: () => void; className?: string
}) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" className={className} aria-label={t('chat:enlarge', { name })} onClick={onOpen ?? (() => setOpen(true))}>
      <img src={image} alt={name} onError={onError} />
    </button>
    {open && <ImageViewer images={[image]} name={name} onClose={() => setOpen(false)} />}
  </>
}

/** 확대 보기. 여러 장이면 단추와 좌우 화살표로 넘긴다 */
export function ImageViewer({ images, start = 0, name, onClose }: { images: string[]; start?: number; name: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [index, setIndex] = useState(start)
  const move = (step: number) => setIndex(value => Math.min(images.length - 1, Math.max(0, value + step)))
  useEffect(() => { dialog.current?.showModal() }, [])
  return <dialog ref={dialog} className="sent-file-dialog" aria-label={name} onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) dialog.current?.close() }}
    onKeyDown={event => { if (event.key === 'ArrowLeft') move(-1); else if (event.key === 'ArrowRight') move(1) }}>
    <button type="button" className="icon-btn sent-file-close" aria-label={t('common:close')} title={t('chat:closeEsc')} autoFocus onClick={() => dialog.current?.close()}>×</button>
    <img src={images[index]} alt={name} />
    {images.length > 1 && <div className="sent-file-pages">
      <button type="button" className="icon-btn" aria-label={t('chat:previousImage')} disabled={index === 0} onClick={() => move(-1)}>‹</button>
      <span aria-live="polite">{index + 1} / {images.length}</span>
      <button type="button" className="icon-btn" aria-label={t('chat:nextImage')} disabled={index === images.length - 1} onClick={() => move(1)}>›</button>
    </div>}
  </dialog>
}
