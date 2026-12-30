// 파일 나무(한 폴더씩), 파일 읽기·쓰기
import { t } from '../../shared/i18n'
import { formatNumber } from '../../shared/i18n/format'
import { realFsp as fsp } from '../fs/realFs'
import type { Stats } from 'node:fs'
import path from 'node:path'
import { EDITOR_CHUNK_BYTES, type EditorFileChunk, type EditorWriteResult, type FileContent, type TreeEntry } from '../../shared/ipc-types'
import { resolveInside } from './paths'

// 변경 비교 등 전체 문자열을 한 번에 받는 호출의 제한. 편집기는 청크로 읽는다.
const MAX_READ_BYTES = 5 * 1024 * 1024
export const EDITOR_CONFIRM_BYTES = 50 * 1024 * 1024
const versionOf = (st: Stats): string => `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }) // VS Code 처럼 영문·숫자 다음 한글
const segments = (rel: string): string[] => rel.split(/[\\/]+/).filter(Boolean)

/** 한 폴더의 바로 아래 항목. 폴더 먼저, 이름 순. node_modules·.git 도 보이되 열 때만 읽는다 */
export async function listDir(root: string, relDir: string): Promise<TreeEntry[]> {
  const dir = resolveInside(root, relDir)
  const dirents = await fsp.readdir(dir, { withFileTypes: true })
  const base = segments(relDir).join('/')
  const entries = await Promise.all(
    dirents.map(async (d): Promise<TreeEntry> => {
      let isDir = d.isDirectory()
      if (d.isSymbolicLink()) {
        try {
          isDir = (await fsp.stat(path.join(dir, d.name))).isDirectory()
        } catch {
          isDir = false
        }
      }
      return { name: d.name, relPath: base ? `${base}/${d.name}` : d.name, isDir }
    })
  )
  return entries.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : collator.compare(a.name, b.name)))
}

export async function readText(root: string, relPath: string, outside = false): Promise<FileContent> {
  const file = resolveInside(root, relPath, outside)
  const st = await fsp.stat(file)
  if (st.isDirectory()) throw new Error(t('main:openFolderAsFile'))
  if (st.size > MAX_READ_BYTES) {
    throw new Error(t('main:fileTooLarge', { size: formatNumber(st.size / 1024 / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false }) }))
  }
  const buf = await fsp.readFile(file)
  if (buf.subarray(0, 8000).includes(0)) throw new Error(t('main:binaryFile'))
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf)
  } catch {
    throw new Error(t('main:notUtf8'))
  }
  return { text, encoding: 'utf8' }
}

export async function readEditorChunk(root: string, relPath: string, outside: boolean, offset: number, expectedVersion?: string): Promise<EditorFileChunk> {
  if (!Number.isSafeInteger(offset) || offset < 0 || (offset !== 0 && !expectedVersion)) throw new Error(t('main:invalidOffset'))
  const file = resolveInside(root, relPath, outside)
  if (!(await fsp.stat(file)).isFile()) throw new Error(t('main:regularFile'))
  const handle = await fsp.open(file, 'r')
  const changed = () => new Error(t('main:fileChanged'))
  try {
    const stat = await handle.stat()
    const { size } = stat
    const version = versionOf(stat)
    if (expectedVersion !== undefined && version !== expectedVersion) throw changed()
    if (size > EDITOR_CONFIRM_BYTES && !expectedVersion) return { size, version, bytes: null }
    if (offset > size) throw new Error(t('main:offsetTooLarge'))
    const bytes = new Uint8Array(Math.min(EDITOR_CHUNK_BYTES, size - offset))
    for (let total = 0; total < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, offset + total)
      if (!bytesRead) throw changed()
      total += bytesRead
    }
    if (versionOf(await handle.stat()) !== version) throw changed()
    return { size, version, bytes }
  } finally {
    await handle.close()
  }
}

/** VS Code fileService의 덮어쓰기 방지와 같게 수정 시각·크기로 보고, 쓸 내용과 이미 같으면 충돌이 아니다 */
async function writeConflict(file: string, text: string, expected: string | null): Promise<'changed' | 'deleted' | undefined> {
  const stat = await fsp.stat(file).catch(error => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
    throw error
  })
  if (!stat) return expected === null ? undefined : 'deleted'
  if (expected !== null) {
    const [, size, mtime] = expected.split(':')
    if (`${stat.size}:${stat.mtimeMs}` === `${size}:${mtime}`) return
  }
  const body = Buffer.from(text, 'utf8')
  if (stat.size === body.length && body.equals(await fsp.readFile(file))) return
  return 'changed'
}

/** expected: 편집기가 읽은 파일 버전(null이면 지워진 것으로 알고 있음). 다르면 쓰지 않는다. 없으면 그대로 덮어쓴다 */
export async function writeText(root: string, relPath: string, text: string, outside = false, expected?: string | null): Promise<EditorWriteResult> {
  if (typeof text !== 'string') throw new Error(t('main:invalidContent'))
  if (segments(relPath).length === 0) throw new Error(t('main:emptyPath'))
  const file = resolveInside(root, relPath, outside)
  if (expected !== undefined) {
    const conflict = await writeConflict(file, text, expected)
    if (conflict) return { conflict }
  }
  await fsp.writeFile(file, text, 'utf8')
  return { version: versionOf(await fsp.stat(file)) }
}
