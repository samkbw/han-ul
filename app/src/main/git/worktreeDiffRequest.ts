import path from 'node:path'
import type { GitDiffRequest } from '../../shared/ipc-types'
import { realFs } from '../fs/realFs'
import { isInside, resolveFile, toRel } from '../projects/paths'

/** 프로젝트 안에서 파일에 가장 가까운 저장소의 HEAD ↔ 작업 파일 비교를 고른다. */
export function worktreeDiffRequest(project: string, file: string): GitDiffRequest | null {
  const root = resolveFile(project, '.').absolutePath
  const resolved = resolveFile(root, file)
  const target = path.resolve(root, file)
  if (resolved.outside || target === root || !isInside(root, target) ||
      toRel(root, target).split('/').some(part => part.toLowerCase() === '.git')) return null
  for (let dir = path.dirname(target); isInside(root, dir); dir = path.dirname(dir)) {
    if (realFs.existsSync(path.join(dir, '.git'))) {
      return { repo: toRel(root, dir) || '.', path: toRel(dir, target), staged: true }
    }
    if (dir === root) break
  }
  return null
}
