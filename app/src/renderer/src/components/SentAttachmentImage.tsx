import { useEffect, useState } from 'react'
import type { Attachment } from '@shared/ipc-types'
import { api } from '../api'
import { ImagePreview } from './SentFiles'

export function SentAttachmentImage({ conversationId, messageId, taskId, attachment }: {
  conversationId: string; messageId: string; taskId?: string; attachment: Attachment
}) {
  const { path, name, thumbnail } = attachment
  const [image, setImage] = useState<string>()
  useEffect(() => {
    let current = true
    setImage(undefined)
    void api.invoke('result.sentFile', conversationId, messageId, path, 'image', taskId)
      .then(source => { if (current) setImage(source) }, () => { /* 첨부 칩은 계속 표시한다. */ })
    return () => { current = false }
  }, [conversationId, messageId, path, taskId])

  if (image) return <ImagePreview image={image} name={name} className="attachment-preview" onError={() => setImage(undefined)} />
  if (thumbnail) return <img src={thumbnail} alt={name} />
  return <span aria-hidden="true">📄</span>
}
