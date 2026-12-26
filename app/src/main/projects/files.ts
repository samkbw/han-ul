// 파일 나무(한 폴더씩), 파일 읽기·쓰기
import { realFsp as fsp } from '../fs/realFs'
import type { Stats } from 'node:fs'
import path from 'node:path'
import type { EditorFileChunk, FileContent, TreeEntry } from '../../shared/ipc-types'
import { resolveInside } from './paths'

// 변경 비교 등 전체 문자열을 한 번에 받는 호출의 제한. 편집기는 청크로 읽는다.
const MAX_READ_BYTES = 5 * 1024 * 1024
export const EDITOR_CONFIRM_BYTES = 50 * 1024 * 1024
const EDITOR_CHUNK_BYTES = 1024 * 1024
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
  if (st.isDirectory()) throw new Error('폴더는 열 수 없습니다.')
  if (st.size > MAX_READ_BYTES) {
    throw new Error(`파일이 너무 큽니다 (${(st.size / 1024 / 1024).toFixed(1)}MB). 5MB 이하만 열 수 있습니다.`)
  }
  const buf = await fsp.readFile(file)
  if (buf.subarray(0, 8000).includes(0)) throw new Error('글자 파일이 아니어서(바이너리) 열 수 없습니다.')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf)
  } catch {
    throw new Error('UTF-8 글자 파일이 아니어서 열 수 없습니다.')
  }
  return { text, encoding: 'utf8' }
}

export async function readEditorChunk(root: string, relPath: string, outside: boolean, offset: number, expectedVersion?: string): Promise<EditorFileChunk> {
  if (!Number.isSafeInteger(offset) || offset < 0 || (offset !== 0 && !expectedVersion)) throw new Error('읽을 위치가 올바르지 않습니다.')
  const file = resolveInside(root, relPath, outside)
  if (!(await fsp.stat(file)).isFile()) throw new Error('일반 파일만 편집기에서 열 수 있습니다.')
  const handle = await fsp.open(file, 'r')
  const versionOf = (st: Stats): string => `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`
  const changed = () => new Error('읽는 중 파일이 바뀌었습니다. 다시 열어 주세요.')
  try {
    const stat = await handle.stat()
    const { size } = stat
    const version = versionOf(stat)
    if (expectedVersion !== undefined && version !== expectedVersion) throw changed()
    if (size > EDITOR_CONFIRM_BYTES && !expectedVersion) return { size, version, bytes: null }
    if (offset > size) throw new Error('읽을 위치가 파일 크기를 넘습니다.')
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

export async function writeText(root: string, relPath: string, text: string, outside = false): Promise<void> {
  if (typeof text !== 'string') throw new Error('저장할 내용이 올바르지 않습니다.')
  if (segments(relPath).length === 0) throw new Error('파일 경로가 비어 있습니다.')
  const file = resolveInside(root, relPath, outside)
  await fsp.writeFile(file, text, 'utf8')
}
