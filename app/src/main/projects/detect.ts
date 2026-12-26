// 여러 프로젝트가 든 상위 폴더인지 본다(자신에게 .git이 없고, 프로젝트처럼 보이는 하위 폴더가 둘 이상).
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

export const PROJECT_MARKERS = ['.git', 'package.json', 'pyproject.toml', 'CLAUDE.md', 'AGENTS.md']
export interface DetectFs { exists(p: string): boolean; subdirs(dir: string): string[] }
const realFs: DetectFs = {
  exists: existsSync,
  subdirs: dir => readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && d.name !== 'node_modules').map(d => d.name)
}

export function isMultiProject(root: string, fs: DetectFs = realFs): boolean {
  if (fs.exists(path.join(root, '.git'))) return false
  let count = 0
  for (const name of fs.subdirs(root)) {
    if (PROJECT_MARKERS.some(m => fs.exists(path.join(root, name, m))) && ++count >= 2) return true
  }
  return false
}
