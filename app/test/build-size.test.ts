import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))

test('renderer-only packages are bundled but excluded from production node_modules', () => {
  for (const name of ['mermaid', 'react-markdown', 'remark-gfm', 'monaco-editor', '@monaco-editor/react']) {
    assert.ok(manifest.devDependencies[name], name)
    assert.equal(manifest.dependencies[name], undefined, name)
    assert.equal(lock.packages[`node_modules/${name}`].dev, true, name)
  }
  assert.equal(lock.packages['node_modules/@mermaid-js/parser'].dev, true)
})

test('main process external and dynamically loaded packages remain production dependencies', () => {
  for (const name of ['better-sqlite3', 'chokidar', 'electron-updater', 'jsonc-parser', 'koffi', 'node-pty', 'smol-toml']) {
    assert.ok(manifest.dependencies[name], name)
    assert.notEqual(lock.packages[`node_modules/${name}`].dev, true, name)
  }
})
