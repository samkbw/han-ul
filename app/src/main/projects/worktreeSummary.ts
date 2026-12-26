import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import type { GitFileSummary } from '../../shared/ipc-types'
import { gitRepoStatus } from '../fs/gitOps'
import { gitEnv } from '../fs/gitStatus'
import { realFsp } from '../fs/realFs'
import { worktreeDiffRequest } from '../git/worktreeDiffRequest'
import { logOp } from '../log'
import { resolveInside } from './paths'

const exec = promisify(execFile)
const flags = ['--numstat', '-z', '--no-color', '--no-ext-diff', '--no-textconv']

async function diff(cwd: string, args: string[], noIndex = false): Promise<string> {
  try {
    return (await exec('git', ['--literal-pathspecs', 'diff', ...flags, ...args],
      { cwd, env: gitEnv(), windowsHide: true, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 })).stdout
  } catch (e) {
    const error = e as { code?: number; stdout?: string }
    if (noIndex && error.code === 1) return error.stdout ?? ''
    throw e
  }
}

function lineCounts(record: string): Pick<GitFileSummary, 'added' | 'deleted'> {
  const counts = /^(\d+)\t(\d+)\t/.exec(record)
  return counts ? { added: Number(counts[1]), deleted: Number(counts[2]) } : {}
}

/** Git emits raw status first and then a numstat record for each path. */
function trackedSummaries(output: string, summaries: Map<string, GitFileSummary>, paths: Map<string, string>) {
  const records = output.split('\0')
  let i = 0
  for (; records[i]?.startsWith(':'); i += 2) {
    const file = paths.get(records[i + 1])
    if (!file) continue
    const code = records[i].split(' ').at(-1)
    const status = code === 'A' || code === 'D' ? code : 'M'
    summaries.set(file, { path: file, status })
  }
  for (; i < records.length; i++) {
    const record = records[i]
    const file = paths.get(record.slice(record.indexOf('\t', record.indexOf('\t') + 1) + 1))
    const summary = file ? summaries.get(file) : undefined
    if (summary) Object.assign(summary, lineCounts(record))
  }
}

/** Batch tracked files per repository and count untracked files against an empty file. */
export function worktreeDiffSummary(root: string, files: string[]): Promise<GitFileSummary[]> {
  return logOp('git', `worktree summary ${files.length} files`, async () => {
    const repos = new Map<string, Map<string, string>>()
    for (const file of new Set(files)) {
      const request = worktreeDiffRequest(root, file)
      if (!request) continue
      const paths = repos.get(request.repo) ?? new Map<string, string>()
      paths.set(request.path, file)
      repos.set(request.repo, paths)
    }
    const summaries = new Map<string, GitFileSummary>()
    for (const [repo, paths] of repos) {
      const { marks, branch } = await gitRepoStatus(root, repo)
      const cwd = resolveInside(root, repo)
      if (!branch?.unborn) {
        let batch: string[] = [], length = 0
        const flush = async () => {
          if (batch.length) trackedSummaries(await diff(cwd, ['--raw', '--no-renames', 'HEAD', '--', ...batch]), summaries, paths)
          batch = []
          length = 0
        }
        for (const rel of paths.keys()) {
          if (length + rel.length > 12_000) await flush()
          batch.push(rel)
          length += rel.length + 3
        }
        await flush()
      }
      const additions = marks.filter(([rel, mark]) => paths.has(rel) && (mark === '??' || (branch?.unborn && mark[0] === 'A')))
      for (let i = 0; i < additions.length; i += 4) {
        await Promise.all(additions.slice(i, i + 4).map(async ([rel]) => {
          resolveInside(cwd, rel)
          const info = await realFsp.lstat(path.join(cwd, rel)).catch(error => {
            if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
          })
          if (!info?.isFile() && !info?.isSymbolicLink()) return
          const output = await diff(cwd, ['--no-index', '--', '/dev/null', rel], true)
          const file = paths.get(rel)!
          summaries.set(file, { path: file, status: 'A', ...lineCounts(output.split('\0', 1)[0]) })
        }))
      }
    }
    return [...new Set(files)].flatMap(file => {
      const summary = summaries.get(file)
      return summary ? [summary] : []
    })
  })
}

export type RepoLineCounts = { staged: Record<string, [number, number]>; changes: Record<string, [number, number]> }
const UNTRACKED_COUNT_LIMIT = 200

function numstatRecords(output: string, into: Record<string, [number, number]>) {
  for (const record of output.split('\0')) {
    const match = /^(\d+)\t(\d+)\t(.+)$/s.exec(record)
    if (match) into[match[3]] = [Number(match[1]), Number(match[2])]
  }
}

// 새 파일 줄 수는 파일마다 Git을 따로 불러 느리므로, 크기·수정 시각이 같으면 이전 값을 쓴다.
const untrackedCache = new Map<string, { size: number; mtimeMs: number; counts: [number, number] }>()

/** Git 목록의 줄 수: 스테이징됨은 HEAD↔인덱스, 변경 사항은 인덱스↔작업 파일(새 파일은 빈 파일과 비교). 이진 파일은 빠짐.
 * 새 파일 목록은 화면이 이미 읽은 Git 상태에서 받는다(git status를 다시 부르지 않음). */
export function repoLineCounts(root: string, repo: string, untracked: string[]): Promise<RepoLineCounts> {
  return logOp('git', `line counts ${repo}`, async () => {
    const cwd = resolveInside(root, repo)
    const result: RepoLineCounts = { staged: {}, changes: {} }
    const [cached, worktree] = await Promise.all([diff(cwd, ['--no-renames', '--cached']), diff(cwd, ['--no-renames'])])
    numstatRecords(cached, result.staged)
    numstatRecords(worktree, result.changes)
    const files = untracked.slice(0, UNTRACKED_COUNT_LIMIT)
    let counted = 0
    for (let i = 0; i < files.length; i += 8) {
      await Promise.all(files.slice(i, i + 8).map(async rel => {
        const full = resolveInside(cwd, rel)
        const info = await realFsp.lstat(full).catch(() => undefined)
        if (!info?.isFile()) return
        const hit = untrackedCache.get(full)
        if (hit && hit.size === info.size && hit.mtimeMs === info.mtimeMs) { result.changes[rel] = hit.counts; return }
        counted++
        const counts = lineCounts((await diff(cwd, ['--no-index', '--', '/dev/null', rel], true)).split('\0', 1)[0])
        if (counts.added === undefined) return
        const value: [number, number] = [counts.added, counts.deleted ?? 0]
        untrackedCache.set(full, { size: info.size, mtimeMs: info.mtimeMs, counts: value })
        result.changes[rel] = value
      }))
    }
    if (files.length) console.info(`[git] line counts ${repo}: new files ${files.length} (counted ${counted}, cached ${files.length - counted})`)
    return result
  })
}
