import './helpers/i18n'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { browserFile } from '../src/main/browser/browserFile'
import { preparePreviewFile } from '../src/main/browser/openResult'

const transportStreamMime = 'video/vnd.dlna.mpeg-tts'
const nullPacket = Buffer.alloc(188, 0xff)
nullPacket.set([0x47, 0x1f, 0xff, 0x10])

const cases = [
  { file: 'text.ts', content: '\uFEFFconst 이름 = 1\n', mime: transportStreamMime, text: true },
  { file: 'empty.ts', content: '', mime: transportStreamMime, text: true },
  { file: 'stream.ts', content: Buffer.concat([nullPacket, nullPacket, nullPacket]), mime: transportStreamMime, text: false },
  { file: 'boundary.ts', content: 'a'.repeat(7999) + '한', mime: transportStreamMime, text: true },
  { file: 'invalid.ts', content: Buffer.from([0xc3]), mime: transportStreamMime, text: false },
  { file: 'text.ogg', content: 'text', mime: 'audio/ogg', text: true },
  { file: 'image.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"/>', mime: 'image/svg+xml', text: false }
]

for (const { file, content, mime, text } of cases) {
  test(`browser file MIME and Preview agree for ${file}`, async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'hanul-browser-file-'))
    try {
      const absolute = path.join(root, file)
      writeFileSync(absolute, content)
      const inspect = (file: string) => browserFile(file, async () => mime)
      assert.deepEqual(await inspect(absolute), { url: pathToFileURL(absolute).href, mime: text ? 'text/plain' : mime })
      const preview = preparePreviewFile(root, file, async file => (await inspect(file)).mime)
      if (text) await assert.rejects(preview, /지원하지 않는 파일/)
      else assert.deepEqual(await preview, { path: file, outside: false, format: 'web' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}
