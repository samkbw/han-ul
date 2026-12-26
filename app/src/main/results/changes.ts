// 한 턴(총괄 답 또는 워커 작업)에서 AI가 만들거나 고친 파일을 모은다. 같은 파일은 한 번만, 마지막 상태로.
import path from 'node:path'
import type { ResultFile } from '../../shared/ipc-types'

export class FileChanges {
  private files = new Map<string, ResultFile>()
  constructor(private cwd: string) {}
  add(file: string, change: ResultFile['change']): void {
    const abs = path.resolve(this.cwd, file)
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs
    const before = this.files.get(key)?.change
    // 새로 만들고 또 고치면 새 파일, 만들었다 지우면 없던 일, 지웠다 다시 만들면 고침
    const next = before === 'create' && change === 'edit' ? 'create'
      : before === 'create' && change === 'delete' ? null
        : before === 'delete' && change !== 'delete' ? 'edit' : change
    if (!next) { this.files.delete(key); return }
    const rel = path.relative(this.cwd, abs)
    const inside = rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
    this.files.set(key, { path: (inside ? rel : abs).split(path.sep).join('/'), change: next })
  }
  list(): ResultFile[] { return [...this.files.values()] }
}
