import { t } from '../shared/i18n'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, unlinkSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { logOpSync } from './log'
import type { Attachment } from '../shared/ipc-types'

export const MAX_ATTACHMENTS = 20
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export interface ImageInput { path: string; mediaType: string; data: string }
const mime: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
export function checkLimits(items: Attachment[]): void {
  if (!Array.isArray(items) || items.length > MAX_ATTACHMENTS) throw new Error(t('main:attachmentLimit'))
  if (items.some(a => a.kind === 'image' && a.size > MAX_IMAGE_BYTES)) throw new Error(t('main:imageLimit'))
}
export function fileAttachment(file: string): Attachment {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error(t('main:fullPath'))
  const absolute = realpathSync(file), st = statSync(absolute)
  if (!st.isFile() && !st.isDirectory()) throw new Error(t('main:attachmentKind'))
  const a: Attachment = { path: absolute, name: path.basename(absolute), kind: st.isDirectory() ? 'folder' : mime[path.extname(absolute).toLowerCase()] ? 'image' : 'file', size: st.size }
  checkLimits([a]); return a
}
export function pasteBytes(dataUrl: string): Buffer {
  if (typeof dataUrl !== 'string' || dataUrl.length > MAX_IMAGE_BYTES * 1.4 || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) throw new Error(t('main:pasteFormat'))
  const bytes = Buffer.from(dataUrl.split(',')[1], 'base64')
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(t('main:imageLimit'))
  if (!bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error(t('main:invalidPng'))
  return bytes
}
export function outsideRoot(file: string, root: string): boolean {
  const rel = path.relative(root, file)
  return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)
}
export function attachmentBlock(text: string, items: Attachment[], _root: string): string {
  return [text, items.length ? '[HANUL:attachments]' + JSON.stringify(items.map(a => a.path)) : ''].filter(Boolean).join('\n\n')
}
/** 그림으로 보낼 수 있는 파일인지. 기록의 첨부는 이름만으로 그림이라 적혀 있어 보낼 때와 같은 기준으로 다시 본다 */
export function sendableImage(file: string): boolean {
  const stat = statSync(file, { throwIfNoEntry: false })
  return !!stat?.isFile() && path.extname(file).toLowerCase() in mime && stat.size <= MAX_IMAGE_BYTES
}
/** 지시에 경로 전체가 적힌 첨부만 고른다. 다른 파일 경로의 앞부분으로만 나온 것은 뺀다 */
export function mentionedAttachments<T extends { path: string }>(text: string, items: T[]): T[] {
  const spans = items.flatMap(item => {
    // JSON으로 적은 경로는 역슬래시가 두 개다
    const forms = new Set([item.path, JSON.stringify(item.path).slice(1, -1)])
    return [...forms].flatMap(form => {
      const found: { item: T; start: number; end: number }[] = []
      for (let start = text.indexOf(form); start >= 0; start = text.indexOf(form, start + 1)) {
        const end = start + form.length
        if (!/^(?:\w|[-.\\/]\w)/.test(text.slice(end, end + 2))) found.push({ item, start, end })
      }
      return found
    })
  })
  return items.filter(item => spans.some(span => span.item === item &&
    !spans.some(other => other.start === span.start && other.end > span.end)))
}
export function prepareAttachments(items: Attachment[], userData: string, thumbnail: (data: string) => string = () => '', conversationId?: string) {
  checkLimits(items)
  const temporary: string[] = []
  const cleanup = () => {
    if (temporary.length) logOpSync('attachments', `cleanup ${temporary.length}`, () => { for (const file of temporary.splice(0)) unlinkSync(file) })
  }
  try {
    const attachments = items.map(a => {
      if (!a.dataUrl) { const actual = fileAttachment(a.path); if (actual.kind === 'image') actual.thumbnail = thumbnail('data:' + mime[path.extname(actual.path).toLowerCase()] + ';base64,' + readFileSync(actual.path).toString('base64')); return actual }
      const bytes = pasteBytes(a.dataUrl)
      const dir = conversationId ? path.join(userData, 'attachments', conversationId) : path.join(userData, 'temp', 'attachments'); mkdirSync(dir, { recursive: true })
      const file = path.join(dir, randomUUID() + '.png'); if (!conversationId) temporary.push(file); writeFileSync(file, bytes)
      return { path: file, name: t('ai:pastedImage'), kind: 'image' as const, size: bytes.length, thumbnail: thumbnail(a.dataUrl) }
    })
    const images = attachments.filter(a => a.kind === 'image').map(a => ({ path: a.path, mediaType: mime[path.extname(a.path).toLowerCase()], data: readFileSync(a.path).toString('base64') }))
    return { attachments, images, cleanup }
  } catch (e) { cleanup(); throw e }
}
export function imageDelivery(text: string, images: ImageInput[], supported: boolean) {
  return { text: !supported && images.length ? attachmentBlock(text, images.filter(i => !text.includes(JSON.stringify(i.path))).map(i => ({ path: i.path, name: path.basename(i.path), kind: 'image', size: 0 })), path.dirname(images[0].path)) : text,
    images: supported ? images : [], notice: !supported && images.length ? t('main:imagesAsPaths') : '' }
}
export function claudeContent(text: string, images: ImageInput[] = []) {
  return images.length ? [{ type: 'text', text }, ...images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } }))] : text
}
export function codexInput(text: string, images: ImageInput[] = []) {
  return [{ type: 'text', text, text_elements: [] }, ...images.map(i => ({ type: 'localImage', path: i.path }))]
}
