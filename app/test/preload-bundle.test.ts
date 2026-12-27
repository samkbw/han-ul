import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

// 격리된 preload는 electron 말고는 모듈을 불러올 수 없고, 언어 모듈이 섞이면 창마다 모든 문구를 싣는다.
for (const entry of ['index', 'notice']) test(`preload/${entry} loads only electron and no language module`, async () => {
  const { metafile } = await build({ entryPoints: [`src/preload/${entry}.ts`], bundle: true, write: false, metafile: true, platform: 'node', packages: 'external', logLevel: 'silent' })
  const [output] = Object.values(metafile.outputs)
  assert.deepEqual([...new Set(output.imports.map(item => item.path))], ['electron'])
  assert.deepEqual(Object.keys(metafile.inputs).filter(file => file.includes('shared/i18n/')), [])
})
