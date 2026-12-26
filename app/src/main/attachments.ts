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
  if (!Array.isArray(items) || items.length > MAX_ATTACHMENTS) throw new Error('첨부는 한 번에 20개까지 가능합니다.')
  if (items.some(a => a.kind === 'image' && a.size > MAX_IMAGE_BYTES)) throw new Error('사진은 한 장에 5MB까지 가능합니다.')
}
export function fileAttachment(file: string): Attachment {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('파일의 전체 경로를 확인해 주세요.')
  const absolute = realpathSync(file), st = statSync(absolute)
  if (!st.isFile() && !st.isDirectory()) throw new Error('파일이나 폴더만 첨부할 수 있습니다.')
  const a: Attachment = { path: absolute, name: path.basename(absolute), kind: st.isDirectory() ? 'folder' : mime[path.extname(absolute).toLowerCase()] ? 'image' : 'file', size: st.size }
  checkLimits([a]); return a
}
export function pasteBytes(dataUrl: string): Buffer {
  if (typeof dataUrl !== 'string' || dataUrl.length > MAX_IMAGE_BYTES * 1.4 || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) throw new Error('붙여넣을 사진은 5MB 이하 PNG여야 합니다.')
  const bytes = Buffer.from(dataUrl.split(',')[1], 'base64')
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('사진은 한 장에 5MB까지 가능합니다.')
  if (!bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('PNG 사진을 확인해 주세요.')
  return bytes
}
export function outsideRoot(file: string, root: string): boolean {
  const rel = path.relative(root, file)
  return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)
}
export function attachmentBlock(text: string, items: Attachment[], _root: string): string {
  return [text, items.length ? '[HANUL:attachments]' + JSON.stringify(items.map(a => a.path)) : ''].filter(Boolean).join('\n\n')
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
      return { path: file, name: '붙여넣은 사진.png', kind: 'image' as const, size: bytes.length, thumbnail: thumbnail(a.dataUrl) }
    })
    const images = attachments.filter(a => a.kind === 'image').map(a => ({ path: a.path, mediaType: mime[path.extname(a.path).toLowerCase()], data: readFileSync(a.path).toString('base64') }))
    return { attachments, images, cleanup }
  } catch (e) { cleanup(); throw e }
}
export function imageDelivery(text: string, images: ImageInput[], supported: boolean) {
  return { text: !supported && images.length ? attachmentBlock(text, images.filter(i => !text.includes(JSON.stringify(i.path))).map(i => ({ path: i.path, name: path.basename(i.path), kind: 'image', size: 0 })), path.dirname(images[0].path)) : text,
    images: supported ? images : [], notice: !supported && images.length ? '이 모델은 사진을 받지 못해 파일 경로로 보냈습니다.' : '' }
}
export function claudeContent(text: string, images: ImageInput[] = []) {
  return images.length ? [{ type: 'text', text }, ...images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } }))] : text
}
export function codexInput(text: string, images: ImageInput[] = []) {
  return [{ type: 'text', text, text_elements: [] }, ...images.map(i => ({ type: 'localImage', path: i.path }))]
}
