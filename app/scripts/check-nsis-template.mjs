import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(appDir, 'build/nsis/upstream-sha256.json'), 'utf8'))
const localChanges = JSON.parse(readFileSync(join(appDir, 'build/nsis/local-changes.json'), 'utf8'))

export function fingerprint(root, prefix = '', normalizeLineEndings = false) {
  const files = {}
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const relative = prefix + entry.name
    // The local work-progress plugin writes runtime logs in the compiler's cwd.
    if (relative === 'logs') continue
    const path = join(root, entry.name)
    if (entry.isDirectory()) Object.assign(files, fingerprint(path, relative + '/', normalizeLineEndings))
    else if (entry.isFile()) {
      const bytes = readFileSync(path)
      const content = normalizeLineEndings ? bytes.toString('utf8').replace(/\r\n/g, '\n') : bytes
      files[relative] = createHash('sha256').update(content).digest('hex')
    }
  }
  return files
}

export function changedFiles(expected, actual) {
  return [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
    .filter(file => expected[file] !== actual[file]).sort()
}

export function checkLocalChanges(expected, actual, reasons) {
  const changed = changedFiles(expected, actual)
  const unexpected = changed.filter(file => !actual[file] || !reasons[file]?.trim())
  const stale = Object.keys(reasons).filter(file => !changed.includes(file))
  if (unexpected.length || stale.length) {
    throw new Error([
      ...unexpected.map(file => `미기록 또는 삭제된 복사본: ${file}`),
      ...stale.map(file => `변경되지 않은 복사본의 기록: ${file}`)
    ].join('\n'))
  }
  return changed.length
}

export function checkTemplate() {
  const builder = require('electron-builder/package.json')
  const libManifest = require.resolve('app-builder-lib/package.json')
  const lib = require(libManifest)
  const upstreamDir = join(dirname(libManifest), 'templates/nsis')
  const actual = fingerprint(upstreamDir)
  const changed = changedFiles(manifest.files, actual)
  if (builder.version !== manifest.version || lib.version !== manifest.version || changed.length) {
    throw new Error([
      `기준 버전: ${manifest.version}, 설치된 electron-builder: ${builder.version}, app-builder-lib: ${lib.version}`,
      ...changed.map(file => `변경된 원본: ${file}`),
      '원본 변경 내용을 검토해 한울 복사본에 반영하고, 지문·버전 고지를 갱신한 뒤 설치기와 제거기를 다시 검증하세요.'
    ].join('\n'))
  }
  checkLocalChanges(fingerprint(upstreamDir, '', true), fingerprint(join(appDir, 'build/nsis'), '', true), localChanges)
  return Object.keys(actual).length
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const started = performance.now()
  console.info('[NSIS] 원본 템플릿 지문 검사 시작')
  try {
    console.info(`[NSIS] ${checkTemplate()}개 파일 검사 완료 (${Math.round(performance.now() - started)}ms)`)
  } catch (error) {
    console.error(`[NSIS] 검사 실패: ${error.message}`)
    process.exitCode = 1
  }
}
