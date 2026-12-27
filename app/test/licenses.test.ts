import './helpers/i18n'
import { t } from '../src/shared/i18n'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PackageLicense } from '../src/shared/help'

const require = createRequire(import.meta.url)
const { createPackage } = require('@electron/asar')
const afterPack = require('../scripts/licenses.cjs')

test('설치되는 패키지 및 라이선스 전문을 asar에서 자동 생성한다', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hanul-licenses-'))
  try {
    const source = join(root, 'source')
    const resources = join(root, 'resources')
    await mkdir(resources)
    async function pkg(path: string, metadata: object, license?: string) {
      const dir = join(source, 'node_modules', path)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'package.json'), JSON.stringify(metadata))
      if (license) await writeFile(join(dir, 'LICENSE.txt'), license)
    }
    await pkg('runtime', { name: 'runtime', version: '1.0.0', license: 'MIT', repository: 'example' }, 'MIT License\nCopyright runtime')
    await pkg('@scope/binary', { name: '@scope/binary', version: '1.0.0', license: 'MIT', repository: 'example' })
    await pkg('runtime/node_modules/nested', { name: 'nested', version: '2.0.0' }, 'MIT License\nCopyright nested')
    await pkg('missing', { name: 'missing', version: '1.0.0', license: 'MIT', author: 'author' })
    const bundleRoot = join(root, 'build', 'node_modules', '@scope', 'bundled')
    await mkdir(bundleRoot, { recursive: true })
    await writeFile(join(bundleRoot, 'package.json'), JSON.stringify({ name: '@scope/bundled', version: '3.0.0', license: 'MIT' }))
    await writeFile(join(bundleRoot, 'LICENSE'), 'MIT License\nCopyright bundled')
    await writeFile(join(bundleRoot, 'ThirdPartyNotices.txt'), 'Third party notice')
    const bundled = afterPack.collectBundledPackages([
      join(bundleRoot, 'index.js'), join(bundleRoot, 'other.js') + '?worker',
      join(source, 'node_modules', 'runtime', 'index.js'), join(source, 'index.js')
    ])
    assert.equal(bundled.length, 2)
    await mkdir(join(source, 'out', 'renderer'), { recursive: true })
    await writeFile(join(source, 'out', 'renderer', 'bundled-licenses-abc.json'), JSON.stringify(bundled))
    const mit = await readFile(new URL('../../LICENSE', import.meta.url), 'utf8')
    await writeFile(join(resources, 'LICENSE'), mit)
    await createPackage(source, join(resources, 'app.asar'))
    await afterPack({ appOutDir: root })
    const entries: PackageLicense[] = JSON.parse(await readFile(join(resources, 'npm-licenses.json'), 'utf8'))
    assert.equal(entries.length, 5)
    assert.deepEqual(entries.find(entry => entry.name === '@scope/bundled')?.documents, [
      { file: 'LICENSE', text: 'MIT License\nCopyright bundled' },
      { file: 'ThirdPartyNotices.txt', text: 'Third party notice' }
    ])
    assert.deepEqual(entries.find(entry => entry.name === 'runtime')?.documents, [{ file: 'LICENSE.txt', text: 'MIT License\nCopyright runtime' }])
    assert.deepEqual(entries.find(entry => entry.name === '@scope/binary')?.documents, [{ file: 'runtime/LICENSE.txt', text: 'MIT License\nCopyright runtime' }])
    assert.equal(entries.find(entry => entry.name === 'nested')?.license, 'MIT')
    assert.match(entries.find(entry => entry.name === 'missing')!.documents[0].text, /패키지 작성자: author/)
    assert.doesNotMatch(entries.find(entry => entry.name === 'missing')!.documents[0].text, /samkbw/)
    assert.ok(entries.every(entry => entry.name && entry.version && entry.license && entry.documents.every(doc => doc.text)))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('한울 MIT 전문과 설치 및 도움말 연결', async () => {
  const mit = await readFile(new URL('../../LICENSE', import.meta.url), 'utf8')
  assert.match(mit, /Copyright \(c\) 2026 samkbw/)
  assert.match(mit, /THE SOFTWARE IS PROVIDED "AS IS"/)
  const config = await readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8')
  assert.match(config, /copyright: Copyright © 2026 samkbw/)
  assert.match(config, /afterPack: scripts\/licenses.cjs/)
  assert.match(config, /from: \.\.\/LICENSE\s+to: LICENSE/)
  const about = await readFile(new URL('../src/renderer/src/help/AboutDialog.tsx', import.meta.url), 'utf8')
  assert.match(about, /api.invoke\('help.hanulLicense'\)/)
  assert.match(about, /t\('menu:viewLicense'\)/)
  assert.equal(t('menu:viewLicense'), '라이선스 보기')
  const dialog = await readFile(new URL('../src/renderer/src/help/OpenSourceLicensesDialog.tsx', import.meta.url), 'utf8')
  assert.match(dialog, /api.invoke\('help.openSourceLicenses'\)/)
  assert.match(dialog, /open\('electron'\)/)
  assert.match(dialog, /open\('chromium'\)/)
})
