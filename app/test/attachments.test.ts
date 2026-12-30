import './helpers/i18n'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { attachmentBlock, checkLimits, claudeContent, codexInput, fileAttachment, imageDelivery, MAX_IMAGE_BYTES, mentionedAttachments, prepareAttachments, sendableImage } from '../src/main/attachments'
import { readAttachmentImage } from '../src/main/attachments/preview'
import { fixture, waitFor } from './fakes'
import type { Attachment } from '../src/shared/ipc-types'
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII='
const pasted: Attachment = { path: '', name: '사진.png', kind: 'image', size: 68, dataUrl: png }

test('sent image previews require a recorded image and a physical conversation attachment path', async () => {
  const userData = mkdtempSync(path.join(tmpdir(), 'hanul-attachment-preview-'))
  try {
    const { attachments: [image] } = prepareAttachments([pasted], userData, undefined, 'original-session')
    const message = { id: 'message', text: '', role: 'user' as const, createdAt: 0, attachments: [image] }
    assert.equal(await readAttachmentImage(userData, ['original-session'], message, image.path), png)
    assert.equal(await readAttachmentImage(userData, ['other-session'], message, image.path), undefined)
    assert.equal(await readAttachmentImage(userData, ['original-session'], { ...message, attachments: [] }, image.path), undefined)
    assert.equal(await readAttachmentImage(userData, ['original-session'], { ...message, role: 'lead' }, image.path), undefined)

    const outside = path.join(userData, 'outside.png')
    writeFileSync(outside, Buffer.from(png.split(',')[1], 'base64'))
    const recorded = (file: string) => ({ ...message, attachments: [{ ...image, path: file }] })
    assert.equal(await readAttachmentImage(userData, ['original-session'], recorded(outside), outside), undefined)
    const linkedDirectory = path.join(userData, 'attachments', 'linked-session')
    symlinkSync(userData, linkedDirectory, 'junction')
    const linked = path.join(linkedDirectory, 'outside.png')
    assert.equal(await readAttachmentImage(userData, ['linked-session'], recorded(linked), linked), undefined)
  } finally { rmSync(userData, { recursive: true, force: true }) }
})

test('absolute file and folder blocks mark siblings outside the workspace without copying', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'hanul-attachment-'))
  try {
    mkdirSync(path.join(root, 'project')); mkdirSync(path.join(root, 'project2'))
    const file = path.join(root, 'project', '한글.ts'); writeFileSync(file, 'original')
    const items = [fileAttachment(file), fileAttachment(path.join(root, 'project2'))]
    assert.equal(attachmentBlock('질문', items, path.join(root, 'project')), '질문\n\n[HANUL:attachments]' + JSON.stringify(items.map(a => a.path)))
    assert.equal(readFileSync(file, 'utf8'), 'original')
    assert.throws(() => fileAttachment('relative.ts'), /전체 경로/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
test('count and image size limits accept boundaries and reject excess', () => {
  checkLimits(Array.from({ length: 20 }, () => ({ ...pasted, size: MAX_IMAGE_BYTES })))
  assert.throws(() => checkLimits(Array(21).fill(pasted)), /20개/)
  assert.throws(() => checkLimits([{ ...pasted, size: MAX_IMAGE_BYTES + 1 }]), /5MB/)
})
test('Claude base64 blocks and Codex localImage inputs carry the real image', () => {
  const image = { path: 'C:\\사진.png', mediaType: 'image/png', data: 'YWJj' }
  assert.deepEqual(claudeContent('색?', [image]), [{ type: 'text', text: '색?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YWJj' } }])
  assert.deepEqual(codexInput('색?', [image]), [{ type: 'text', text: '색?', text_elements: [] }, { type: 'localImage', path: image.path }])
  assert.equal(claudeContent('text'), 'text')
})
test('pasted PNG is temporary, dropped files stay in place, partial failures clean up', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-attachment-'))
  try {
    const file = path.join(dir, 'original.png'); writeFileSync(file, Buffer.from(png.split(',')[1], 'base64'))
    const prepared = prepareAttachments([pasted, fileAttachment(file)], dir, () => 'small-thumbnail')
    assert.equal(prepared.images.length, 2)
    assert.equal(prepared.attachments[0].thumbnail, 'small-thumbnail')
    assert.equal(prepared.attachments[0].dataUrl, undefined)
    assert.ok(existsSync(prepared.images[0].path))
    prepared.cleanup(); prepared.cleanup()
    assert.ok(!existsSync(prepared.images[0].path)); assert.ok(existsSync(file))
    assert.throws(() => prepareAttachments([pasted, { ...pasted, dataUrl: 'invalid' }], dir), /PNG/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
test('unsupported image models receive a path and a plain notice', () => {
  const image = { path: path.resolve('picture.png'), mediaType: 'image/png', data: 'abc' }
  const fallback = imageDelivery('색?', [image], false)
  assert.equal(fallback.images.length, 0); assert.ok(fallback.text.includes(JSON.stringify(image.path))); assert.match(fallback.notice, /사진.*경로/)
  assert.equal(imageDelivery('색?', [image], true).images.length, 1)
})
for (const fails of [false, true]) test(`session attachment paths survive reopening and pasted files remain after ${fails ? 'failure' : 'completion'}`, async () => {
  const f = fixture()
  try {
    const service = f.createService(); const conv = service.create(f.project.id, '사진', 'claude')
    service.attachmentThumbnail = () => 'small-thumbnail'
    service.send(conv.id, '', [pasted])
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    await waitFor(() => !!service.snapshot(conv.id).messages[0]?.attachments?.length)
    const stored = service.snapshot(conv.id).messages[0].attachments![0]
    assert.ok(existsSync(stored.path)); assert.equal(stored.dataUrl, undefined)
    f.adapters.claude.sessions[0].emit(fails ? { t: 'error', code: 'model', message: 'fake error' } : { t: 'done', text: '흰색' })
    await waitFor(() => !service.snapshot(conv.id).active && existsSync(stored.path))
    await service.close(); f.reopenDatabase()
    conv.id = service.currentId(conv.id)
    const reopened = f.createService(); await reopened.list(f.project.id); await reopened.refreshHistory(conv.id)
    const message = reopened.sentFileMessage(conv.id, reopened.snapshot(conv.id).messages[0].id)!
    assert.equal(message.attachments![0].path, stored.path)
    const roots = f.db.prepare('SELECT directory FROM attachment_roots WHERE session_id=?').all(conv.id) as { directory: string }[]
    assert.equal(await readAttachmentImage(f.dir, roots.map(root => root.directory), message, stored.path), png)
  } finally { await f.cleanup() }
})

test('unsupported provider capability sends paths without image payloads and saves a notice', async () => {
  const f = fixture()
  try {
    Object.assign(f.adapters.codex, { supportsImages: async () => false })
    const service = f.createService(), conv = service.create(f.project.id, '지원 안 함', 'codex')
    service.send(conv.id, '색?', [pasted])
    await waitFor(() => !!f.adapters.codex.sessions[0]?.sent.length)
    const session = f.adapters.codex.sessions[0]
    await waitFor(() => !!service.snapshot(conv.id).messages.find(m => m.role === 'user')?.attachments?.length)
    const attachment = service.snapshot(conv.id).messages.find(m => m.role === 'user')!.attachments![0]
    assert.ok(session.sent[0].includes(JSON.stringify(attachment.path)))
    assert.equal((session.sendOpts[0] as { images?: unknown[] } | undefined)?.images, undefined)
    assert.ok(service.snapshot(conv.id).messages.some(m => m.role === 'system' && m.text.includes('사진을 받지 못해')))
    session.emit({ t: 'done', text: '경로 확인' })
    await waitFor(() => !service.snapshot(conv.id).active && existsSync(attachment.path))
  } finally { await f.cleanup() }
})

test('cancelling an image turn preserves the owned PNG and its session path', async () => {
  const f = fixture()
  try {
    const service = f.createService(), conv = service.create(f.project.id, '중지', 'claude')
    service.attachmentThumbnail = () => 'small-thumbnail'
    service.send(conv.id, '', [pasted])
    await waitFor(() => !!f.adapters.claude.sessions[0]?.sent.length)
    await waitFor(() => !!service.snapshot(conv.id).messages[0]?.attachments?.length)
    const attachment = service.snapshot(conv.id).messages[0].attachments![0]
    const opts = f.adapters.claude.sessions[0].sendOpts[0] as { images: { path: string; data: string }[] }
    assert.equal(opts.images[0].path, attachment.path)
    assert.equal(opts.images[0].data, png.split(',')[1])
    await service.cancel(conv.id)
    await waitFor(() => !service.snapshot(conv.id).active && existsSync(attachment.path))
    assert.equal(service.snapshot(conv.id).messages[0].attachments![0].path, attachment.path)
  } finally { await f.cleanup() }
})

test('only attachments whose whole path is mentioned are chosen', () => {
  const at = (name: string) => ({ path: 'C:\\그림 폴더\\' + name })
  const a = at('a.png'), backup = at('a.png.backup.png'), spaced = at('a.png (2).png')
  const items = [a, backup, spaced]
  const pick = (text: string) => mentionedAttachments(text, items)
  assert.deepEqual(pick(`${backup.path} 만 봐 줘`), [backup])
  assert.deepEqual(pick(`${spaced.path} 만 봐 줘`), [spaced])
  assert.deepEqual(pick(`${a.path}를 봐 줘`), [a])
  assert.deepEqual(pick(`See ${a.path}.`), [a])
  assert.deepEqual(pick(`[HANUL:attachments]${JSON.stringify([a.path, backup.path])}`), [a, backup])
  assert.deepEqual(mentionedAttachments(backup.path, [a]), [])
  assert.deepEqual(pick(`${a.path}->설명`), [a])
  assert.deepEqual(pick(`${a.path}-2.png`), [])
  assert.deepEqual(pick('그림 없음'), [])
})

test('only files that can be sent as images count as images', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hanul-sendable-'))
  try {
    const make = (name: string, size: number) => { const file = path.join(dir, name); writeFileSync(file, Buffer.alloc(size)); return file }
    assert.equal(sendableImage(make('ok.png', 10)), true)
    assert.equal(sendableImage(make('large.png', MAX_IMAGE_BYTES + 1)), false)
    assert.equal(sendableImage(make('old.bmp', 10)), false)
    mkdirSync(path.join(dir, 'folder.png'))
    assert.equal(sendableImage(path.join(dir, 'folder.png')), false)
    assert.equal(sendableImage(path.join(dir, 'missing.png')), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('images attached before a restart still reach a Codex teammate', async () => {
  const f = fixture()
  try {
    const service = f.createService(), conv = service.create(f.project.id, '사진', 'claude')
    service.attachmentThumbnail = () => ''
    service.send(conv.id, '', [pasted])
    await waitFor(() => !!service.snapshot(conv.id).messages[0]?.attachments?.length)
    const { path: file } = service.snapshot(conv.id).messages[0].attachments![0]
    f.adapters.claude.sessions[0].emit({ t: 'done', text: '흰색' })
    await waitFor(() => !service.snapshot(conv.id).active)
    await service.close(); f.reopenDatabase()
    const id = service.currentId(conv.id)
    const reopened = f.createService(); await reopened.list(f.project.id); await reopened.refreshHistory(id)
    assert.deepEqual(reopened.orchestra.workerImages(id, `${file} 확인`).map(image => image.path), [file])
    assert.deepEqual(reopened.orchestra.workerImages(id, '다른 일'), [])
    rmSync(file)
    assert.deepEqual(reopened.orchestra.workerImages(id, `${file} 확인`), [], '지워진 그림은 보낼 수 없다')
  } finally { await f.cleanup() }
})
