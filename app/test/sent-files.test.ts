import './helpers/i18n'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { claudeActivity, claudeActivityResult, codexActivity } from '../src/main/adapters/types'
import { ResultFiles } from '../src/main/results'
import { applyTranscriptEvent } from '../src/shared/ipc-types'
import { presentationFiles, sentImageType } from '../src/shared/sentFiles'

test('Claude keeps official input through completion and honors display', () => {
  const id = 'send'
  const input = { files: ['chart.PNG', 'report.pdf'], caption: 'Results', status: 'normal', display: 'attach' }
  const activity = claudeActivity({ type: 'tool_use', id, name: 'SendUserFile', input })!
  assert.equal(activity.input, input)
  const pending = applyTranscriptEvent([], { t: 'activity', id, activity: { ...activity, status: 'inProgress' } }, null, 'claude')
  assert.equal(presentationFiles(pending[0]), undefined)
  const status = claudeActivityResult({ type: 'tool_result', tool_use_id: id })
  const completed = applyTranscriptEvent(pending, { t: 'activity', id, activity: { ...activity, status } }, null, 'claude')
  assert.deepEqual(presentationFiles(completed[0]), { paths: input.files, caption: 'Results', inline: false })
  assert.equal(presentationFiles({ provider: 'claude', activity: { ...activity, input: { ...input, display: 'render' } } })?.inline, true)
})

test('unknown tools, invalid payloads and failed sends keep their tool rows', () => {
  const activity = { name: 'SendUserFile', input: { files: ['image.svg'] } }
  for (const other of [
    { ...activity, name: 'Other' },
    { ...activity, server: 'external' },
    { ...activity, status: 'failed' },
    { ...activity, input: { files: ['image.svg', {}] } },
    { ...activity, input: { files: ['image.svg'], display: 'unknown' } }
  ]) assert.equal(presentationFiles({ provider: 'claude', activity: other }), undefined)
  assert.deepEqual(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].map(ext => sentImageType(`image.${ext}`)),
    ['image/png', 'image/jpeg', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'])
})

test('Codex app-server image items use official local paths', () => {
  const picture = 'C:/images/picture.png'
  for (const item of [{ type: 'imageView', path: picture }, { type: 'imageGeneration', savedPath: picture, status: 'completed' }]) {
    assert.deepEqual(presentationFiles({ provider: 'codex', activity: codexActivity(item) })?.paths, [picture])
  }
  assert.equal(presentationFiles({ provider: 'codex', activity: codexActivity({ type: 'imageGeneration', fileId: 'remote-id' }) }), undefined)
})

test('result IPC only reads listed inline images and opens or reveals listed files', async t => {
  const root = await mkdtemp(path.resolve('.tmp-test/sent-file-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(path.join(root, 'chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  await writeFile(path.join(root, 'report.txt'), 'Report')
  const actions: string[] = []
  const results = new ResultFiles(id => id === 'chat' ? root : undefined, {
    openPath: async file => { actions.push(`open:${path.basename(file)}`); return '' },
    showItem: file => { actions.push(`show:${path.basename(file)}`) },
    async saveDialog() { return null },
    async copyFile() {}
  }, () => [])
  const files = { paths: ['chart.svg', 'report.txt'], inline: true, caption: undefined }
  assert.match((await results.sentFile('chat', files, 'chart.svg', 'image'))!, /^data:image\/svg\+xml;base64,/)
  assert.equal(await results.sentFile('chat', { ...files, inline: false }, 'chart.svg', 'image'), undefined)
  assert.equal(await results.sentFile('chat', files, 'report.txt', 'image'), undefined)
  await assert.rejects(results.sentFile('chat', files, 'secret.svg', 'image'), /보낸 파일이 아닙니다/)
  await assert.rejects(results.sentFile('other', files, 'chart.svg', 'image'), /보낸 파일이 아닙니다/)
  await results.sentFile('chat', files, 'report.txt', 'open')
  await results.sentFile('chat', files, 'report.txt', 'show')
  assert.deepEqual(actions, ['open:report.txt', 'show:report.txt'])
})
