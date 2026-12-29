// 실제 위치를 확인하고 프로젝트 밖 접근에는 명시적인 허용을 요구한다.
import { t } from '../../shared/i18n'
import { realFs } from '../fs/realFs'
const { existsSync, realpathSync } = realFs
import path from 'node:path'

export class PathEscapeError extends Error {
  constructor(public absolutePath: string) {
    super(t('main:outsideProject', { path: absolutePath }))
    this.name = 'PathEscapeError'
  }
}

const norm = (p: string) => process.platform === 'win32' ? p.toLowerCase() : p

export function isInside(root: string, target: string): boolean {
  const r = norm(root)
  const t = norm(target)
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep)
}

export function realAbsolute(full: string): string {
  let probe = path.resolve(full)
  const missing: string[] = []
  while (!existsSync(probe)) {
    const up = path.dirname(probe)
    if (up === probe) break
    missing.unshift(path.basename(probe))
    probe = up
  }
  return path.join(realpathSync.native(probe), ...missing)
}

export function isLocal(value: string): boolean {
  return process.platform !== 'win32' || /^[a-z]:[\\/][^:]*$/i.test(value)
}

export function isLocalOrInProject(root: string, target: string): boolean {
  return isLocal(target) || (!isLocal(root) && isInside(root, target))
}

export function resolveFile(root: string, input: string): { absolutePath: string; outside: boolean; relPath: string } {
  if (typeof input !== 'string' || input.includes('\0') || /:(?![\\/])/.test(input)) throw new PathEscapeError(String(input))
  const realRoot = realAbsolute(root)
  const target = path.resolve(realRoot, input)
  if (!isLocalOrInProject(realRoot, target)) throw new Error(t('ai:localOnly'))
  const absolutePath = realAbsolute(target)
  return { absolutePath, outside: !isInside(realRoot, absolutePath), relPath: toRel(realRoot, absolutePath) }
}

export function resolveInside(root: string, input: string, outside = false): string {
  const resolved = resolveFile(root, input)
  if (resolved.outside && !outside) throw new PathEscapeError(resolved.absolutePath)
  return resolved.absolutePath
}

/** 실제 경로 → 루트 기준 '/' 구분 경로 */
export function toRel(root: string, full: string): string {
  return path.relative(root, full).split(path.sep).join('/')
}
