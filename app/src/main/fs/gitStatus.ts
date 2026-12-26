import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { logOp } from '../log'
import { gitMissing } from './gitMissing'
import type { GitBranch, GitStatusResult } from '../../shared/ipc-types'

const exec = promisify(execFile)

export function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT']) {
    delete (env as NodeJS.ProcessEnv)[key]
  }
  return env
}

/** --branch 머리줄("## ...") → 브랜치. 분리된 HEAD·첫 커밋 전도 구분한다. */
export function parseGitBranch(header: string): GitBranch | undefined {
  if (!header.startsWith('## ')) return
  const text = header.slice(3)
  if (text === 'HEAD (no branch)') return { detached: true }
  const unborn = /^(?:No commits yet on|Initial commit on) (.+)$/.exec(text)
  if (unborn) return { name: unborn[1], unborn: true }
  const [name, tracking] = text.split('...', 2)
  if (!tracking) return { name }
  const [upstream, counts] = tracking.split(' [', 2)
  return { name, upstream, ahead: Number(/\bahead (\d+)/.exec(counts ?? '')?.[1] ?? 0),
    behind: Number(/\bbehind (\d+)/.exec(counts ?? '')?.[1] ?? 0), ...(counts === 'gone]' ? { gone: true } : {}) }
}

export function parseGitStatus(output: string, prefix = ''): [string, string][] {
  return parseGitStatusResult(output, prefix).marks
}

export function parseGitStatusResult(output: string, prefix = ''): GitStatusResult {
  const records = output.split('\0')
  const marks: [string, string][] = []
  const renames: [string, string][] = []
  for (let i = 0; i < records.length && records[i]; i++) {
    if (records[i].startsWith('## ')) continue
    const status = records[i].slice(0, 2)
    const file = records[i].slice(3)
    // Porcelain v1 -z는 변경 후 경로를 먼저 쓰고 R/C의 원래 경로를 다음 필드에 쓴다.
    const original = /[RC]/.test(status) ? records[++i] : undefined
    // --ignored는 통째로 무시된 폴더를 "dir/"로 준다: 폴더 경로와 맞추려고 끝 /를 뗀다.
    const rel = status === '!!' ? file.replace(/\/$/, '') : file
    if (rel.startsWith(prefix) && rel.length > prefix.length) {
      marks.push([rel.slice(prefix.length), status])
      if (original?.startsWith(prefix)) renames.push([rel.slice(prefix.length), original.slice(prefix.length)])
    }
  }
  const branch = parseGitBranch(records[0])
  return { branch, marks, ...(renames.length ? { renames } : {}) }
}

export function gitStatus(root: string): Promise<GitStatusResult> {
  return logOp('git', `status ${root}`, async () => {
    const options = { cwd: root, windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024,
      env: gitEnv() }
    try {
      const { stdout: prefix } = await exec('git', ['rev-parse', '--show-prefix'], options)
      const { stdout } = await exec('git', ['--no-optional-locks', 'status', '--porcelain=v1', '--branch', '--ahead-behind', '-z', '--untracked-files=all', '--ignored=matching'], options)
      const result = parseGitStatusResult(stdout, prefix.replace(/\r?\n$/, ''))
      const { branch, marks } = result
      console.info(`[git] status ${root}: 변경 ${marks.filter(([, s]) => s !== '!!').length}개, 무시됨 ${marks.filter(([, s]) => s === '!!').length}개, 브랜치 ${branch?.detached ? '(분리된 HEAD)' : branch?.name ?? '-'}`)
      return result
    } catch (error) {
      const { code, stderr } = error as { code?: number; stderr?: string }
      if (code === 128 && /^fatal: not a git repository\b/.test(stderr ?? '')) return { marks: [] }
      throw gitMissing(error)
    }
  })
}
