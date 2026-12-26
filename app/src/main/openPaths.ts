// '한울로 열기'·연결 프로그램으로 받은 경로(VS Code 방식): 파일은 고급 창 편집기 탭, 폴더는 그 폴더를 연 창.
// 창마다 받을 요청을 쌓아 두고, 화면이 준비되면(또는 알림을 받으면) window.takeOpenPaths로 가져간다.
import { statSync, realpathSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import type { OpenPathRequest } from '../shared/ipc-types'

/** 실행 인자에서 연 경로만 고른다(--로 시작하는 Chromium·한울 옵션은 뺀다). cwd 기준으로 절대 경로로 */
export function pathsFromArgv(args: readonly string[], cwd: string): string[] {
  return args.filter(arg => arg && !arg.startsWith('-')).map(arg => resolve(cwd, arg))
}

/** 있는 파일·폴더만 나눈다. 없는 경로는 missing으로 */
export function classifyPaths(paths: readonly string[]): { files: string[]; folders: { name: string; path: string }[]; missing: string[] } {
  const out = { files: [] as string[], folders: [] as { name: string; path: string }[], missing: [] as string[] }
  for (const path of paths) {
    try {
      const real = realpathSync.native(path)
      if (statSync(real).isDirectory()) out.folders.push({ name: basename(real) || real, path: real })
      else out.files.push(real)
    } catch { out.missing.push(path) }
  }
  return out
}

const queues = new Map<number, OpenPathRequest[]>()
export function queueOpenPath(windowId: number, request: OpenPathRequest): void {
  queues.set(windowId, [...queues.get(windowId) ?? [], request])
}
export function takeOpenPaths(windowId: number): OpenPathRequest[] {
  const list = queues.get(windowId) ?? []
  queues.delete(windowId)
  return list
}
