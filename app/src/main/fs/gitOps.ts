import { t } from '../../shared/i18n'
import { execFile } from 'node:child_process'
import { realFsp } from './realFs'
const { lstat, readdir, readFile, readlink, realpath } = realFsp
import path from 'node:path'
import { promisify } from 'node:util'
import type { GitDiffRequest, GitDiffResult, GitOperation, GitStatusResult } from '../../shared/ipc-types'
import { errMsg, log, logOp } from '../log'
import { isInside, resolveInside } from '../projects/paths'
import { gitProgram, gitEnv, gitQuery } from './gitProgram'
import { parseGitStatusResult } from './gitStatus'
import { gitMissing } from './gitMissing'

const exec = promisify(execFile)
const maxBuffer = 8 * 1024 * 1024
// VS Code git.repositoryScanMaxDepth / git.repositoryScanIgnoredFolders 기본값.
export const repoSearchDepth = 1
export function repoScanIgnores(name: string): boolean {
  return name === '.git' || (process.platform === 'win32' || process.platform === 'darwin' ? name.toLowerCase() : name) === 'node_modules'
}
const activeRepos = new Set<string>()
type RepoSearch = { repos?: string[]; pending?: Promise<string[]>; invalidated: boolean }
const repoSearches = new Map<string, RepoSearch>()

type GitOperationOptions = {
  confirm: (action: 'revert' | 'commit', paths: string[]) => Promise<boolean>
  trash: (file: string) => Promise<void>
}

async function git(repo: string, args: string[], timeout = 15_000, input?: string): Promise<string> {
  try {
    const read = ['rev-parse', 'status', 'ls-tree', 'ls-files', 'show'].includes(args[0])
    const child = exec(gitProgram(repo), read ? await gitQuery(repo, args) : ['--literal-pathspecs', ...args], { cwd: repo, windowsHide: true, timeout, maxBuffer, env: gitEnv() })
    child.child.stdin?.on('error', () => { /* Git의 종료 결과에서 오류를 받는다. */ })
    child.child.stdin?.end(input)
    const { stdout } = await child
    return stdout
  } catch (error) {
    const { stderr, stdout } = error as { stderr?: string; stdout?: string }
    if (stdout || stderr) throw new Error([stdout, stderr].filter(Boolean).join(''))
    throw gitMissing(error)
  }
}

function gitPaths(repo: string, args: string[], files: string[]): Promise<string> {
  // Windows 명령줄 길이를 넘는 일괄 작업도 한 Git 명령으로 실행한다.
  if (files.join(' ').length > 12_000) {
    return git(repo, [...args, '--pathspec-from-file=-', '--pathspec-file-nul'], 15_000, files.join('\0') + '\0')
  }
  return git(repo, [...args, '--', ...files])
}

function fileInfo(file: string) {
  return lstat(file).catch(error => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined
    throw error
  })
}

function safePath(root: string, rel: string): string {
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || rel.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git') ||
      (process.platform === 'win32' && /[:\\]/.test(rel)) || path.isAbsolute(rel)) {
    throw new Error(t('main:gitPath'))
  }
  resolveInside(root, rel)
  return path.join(root, rel)
}

async function hasGitMarker(dir: string): Promise<boolean> {
  const marker = await fileInfo(path.join(dir, '.git'))
  return marker?.isFile() === true || marker?.isDirectory() === true
}

function gitTop(dir: string): Promise<string> {
  return git(dir, ['rev-parse', '--show-toplevel']).then(top => top.replace(/\r?\n$/, ''))
}

async function isRepo(dir: string): Promise<boolean> {
  return await hasGitMarker(dir) && path.relative(dir, await realpath(await gitTop(dir))) === ''
}

async function repoRoot(project: string, rel: string): Promise<string> {
  const root = await realpath(project)
  const repo = rel === '.' ? root : await realpath(safePath(root, rel))
  if (!isInside(root, repo) || !(await isRepo(repo))) throw new Error(t('main:repoMissing'))
  return repo
}

function projectKey(project: string): string {
  const root = path.resolve(project)
  return process.platform === 'win32' ? root.toLowerCase() : root
}

export function invalidateGitRepositories(project: string): void {
  const key = projectKey(project)
  const search = repoSearches.get(key)
  if (search?.pending) search.invalidated = true
  else repoSearches.delete(key)
}

export function forgetGitRepositories(project: string): void {
  repoSearches.delete(projectKey(project))
}

async function scanRepositories(project: string): Promise<string[]> {
  const started = performance.now()
  let realpathMs = 0, walkMs = 0, revParseTotal = 0, revParseMax = 0
  const resolveRealPath = async (file: string) => {
    const start = performance.now()
    try { return await realpath(file) }
    finally { realpathMs += performance.now() - start }
  }
  let outcome = ''
  try {
    const root = await resolveRealPath(project)
    const candidates: string[] = []
    async function visit(dir: string, depth: number): Promise<void> {
      if (await hasGitMarker(dir)) candidates.push(dir)
      if (depth >= repoSearchDepth) return
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && !repoScanIgnores(entry.name)) {
          await visit(path.join(dir, entry.name), depth + 1)
        }
      }
    }
    const walkStarted = performance.now()
    try { await visit(root, 0) }
    finally { walkMs = performance.now() - walkStarted }

    const repos: string[] = []
    for (const dir of candidates) {
      const start = performance.now()
      let top: string
      try { top = await gitTop(dir) }
      catch (error) {
        // git init 중 .git이 먼저 생기거나, 남아 있는 표식이 저장소를 가리키지 않을 수 있다.
        if (/^fatal: (?:not a git repository\b|invalid gitfile format\b)/.test(errMsg(error))) continue
        throw error
      } finally {
        const elapsed = performance.now() - start
        revParseTotal += elapsed
        revParseMax = Math.max(revParseMax, elapsed)
      }
      if (path.relative(dir, await resolveRealPath(top)) === '') repos.push(path.relative(root, dir).split(path.sep).join('/') || '.')
    }
    outcome = `done repos=${repos.length}`
    return repos
  } catch (error) {
    outcome = `error ${errMsg(error).trim().replace(/\s*\r?\n\s*/g, ' ')}`
    throw error
  } finally {
    const ms = (value: number) => `${value.toFixed(1)}ms`
    log.info('git', `repositories ${project} ${outcome} realpath=${ms(realpathMs)} walk=${ms(walkMs)} rev-parse total=${ms(revParseTotal)} max=${ms(revParseMax)} elapsed=${ms(performance.now() - started)}`)
  }
}

export function gitRepositories(project: string, refresh = false): Promise<string[]> {
  const key = projectKey(project)
  let search = repoSearches.get(key)
  if (search?.pending) return search.pending
  if (search?.repos && !refresh) {
    log.info('git', `repositories ${project} cache hit`)
    return Promise.resolve(search.repos)
  }
  search = { invalidated: false }
  repoSearches.set(key, search)
  const entry = search
  entry.pending = (async () => {
    try {
      for (;;) {
        entry.invalidated = false
        try {
          const repos = await scanRepositories(project)
          if (!entry.invalidated) {
            entry.repos = repos
            return repos
          }
        } catch (error) {
          if (!entry.invalidated) throw error
        }
      }
    } catch (error) {
      if (repoSearches.get(key) === entry) repoSearches.delete(key)
      throw error
    } finally {
      entry.pending = undefined
    }
  })()
  return entry.pending
}

async function readStatus(repo: string): Promise<GitStatusResult> {
  return parseGitStatusResult(await git(repo, ['status', '--porcelain=v1', '--branch', '--ahead-behind', '-z', '--untracked-files=all']))
}

export function gitRepoStatus(project: string, rel: string): Promise<GitStatusResult> {
  return logOp('git', `repo status ${project} ${rel}`, async () => readStatus(await repoRoot(project, rel)))
}

function inIndex(status: string): boolean {
  return status !== '??' && status[0] !== ' '
}

function inWorktree(status: string): boolean {
  return status[1] !== ' '
}

function operationPaths(repo: string, files: string[], marks: Map<string, string>, sources: Map<string, string>, column: 0 | 1): string[] {
  const paths = new Set<string>()
  for (const file of files) {
    safePath(repo, file)
    const mark = marks.get(file)
    if (!mark) throw new Error(t('main:gitChanged'))
    paths.add(file)
    const source = sources.get(file)
    if (mark[column] === 'R' && source) {
      safePath(repo, source)
      paths.add(source)
    }
  }
  return [...paths]
}

export function gitOperate(project: string, rel: string, operation: GitOperation, options: GitOperationOptions): Promise<boolean> {
  return logOp('git', `${operation?.action} ${project} ${rel}`, async () => {
    const repo = await repoRoot(project, rel)
    const lock = process.platform === 'win32' ? repo.toLowerCase() : repo
    if (activeRepos.has(lock)) throw new Error(t('main:gitBusy'))
    activeRepos.add(lock)
    try {
      if (operation.action === 'sync') {
        await git(repo, ['pull', '--ff-only', '--no-recurse-submodules'], 120_000)
        await git(repo, ['push', '--recurse-submodules=no'], 120_000)
        return true
      }
      const status = await readStatus(repo)
      const staged = new Map(status.marks.filter(([, mark]) => inIndex(mark)))
      const worktree = new Map(status.marks.filter(([, mark]) => inWorktree(mark)))
      const sources = new Map(status.renames)
      if (operation.action === 'commit') {
        const message = typeof operation.message === 'string' ? operation.message.trim() : ''
        if (!message) throw new Error(t('main:commitMessage'))
        if (!staged.size) {
          const files = [...worktree.keys()]
          if (!files.length) throw new Error(t('main:nothingToCommit'))
          const pathspecs = operationPaths(repo, files, worktree, sources, 1)
          const before = await worktreeVersions(repo, pathspecs)
          if (!(await options.confirm('commit', files))) return false
          await verifyUnchanged(repo, status, pathspecs, before)
          for (const file of pathspecs) safePath(repo, file)
          await gitPaths(repo, ['add'], pathspecs)
        }
        await git(repo, ['commit', '-m', message], 120_000)
        return true
      }
      const { action, paths } = operation
      if (!['stage', 'unstage', 'revert'].includes(action) || !Array.isArray(paths) || !paths.length) {
        throw new Error(t('main:invalidGitAction'))
      }
      const files = [...new Set(paths)]
      const pathspecs = action === 'unstage'
        ? operationPaths(repo, files, staged, sources, 0)
        : operationPaths(repo, files, worktree, sources, 1)
      if (action === 'stage') await gitPaths(repo, ['add'], pathspecs)
      else if (action === 'unstage') {
        await gitPaths(repo, status.branch?.unborn ? ['rm', '--cached', '-f'] : ['restore', '--staged'], pathspecs)
      } else {
        const before = await worktreeVersions(repo, pathspecs)
        if (!(await options.confirm('revert', files))) return false
        await verifyUnchanged(repo, status, pathspecs, before)
        for (const file of pathspecs) safePath(repo, file)
        const tracked = pathspecs.filter(file => worktree.get(file) !== '??')
        if (tracked.length) await gitPaths(repo, ['restore', '--no-recurse-submodules'], tracked)
        for (const file of files) if (worktree.get(file) === '??') {
          const target = safePath(repo, file)
          const info = await fileInfo(target)
          if (!info?.isFile() && !info?.isSymbolicLink()) throw new Error(t('main:revertChanged'))
          await options.trash(target)
        }
      }
      return true
    } finally {
      activeRepos.delete(lock)
    }
  })
}

/** 상태 글자는 같아도 내용이 바뀐 것을 알 수 있게 파일마다 크기와 수정 시각을 적는다 */
async function worktreeVersions(repo: string, files: string[]): Promise<string> {
  return JSON.stringify(await Promise.all(files.map(async file => {
    const info = await fileInfo(safePath(repo, file))
    return info ? [info.size, info.mtimeMs] : null
  })))
}

/** 확인 창을 띄운 사이 Git 상태나 대상 파일이 바뀌었으면 멈춘다 */
async function verifyUnchanged(repo: string, status: GitStatusResult, files: string[], versions: string): Promise<void> {
  if (JSON.stringify(await readStatus(repo)) !== JSON.stringify(status) || await worktreeVersions(repo, files) !== versions) {
    throw new Error(t('main:gitChanged'))
  }
}

function textContent(content: string): string {
  if (content.includes('\0')) throw new Error(t('main:binaryDiff'))
  return content
}

export function gitFileDiff(project: string, request: GitDiffRequest & { indexOnly?: boolean }): Promise<GitDiffResult> {
  return logOp('git', `diff ${request.repo} ${request.path}`, async () => {
    const repo = await repoRoot(project, request.repo)
    const file = safePath(repo, request.path)
    const { branch, marks, renames } = await readStatus(repo)
    const rename = marks.some(([file, mark]) => file === request.path && mark[request.staged ? 0 : 1] === 'R')
    const originalPath = rename ? new Map(renames).get(request.path) ?? request.path : request.path
    safePath(repo, originalPath)
    let original = ''
    if (request.staged && !branch?.unborn) {
      const entry = await git(repo, ['ls-tree', '-z', 'HEAD', '--', originalPath])
      if (/^\d+ blob /.test(entry)) original = await git(repo, ['show', `HEAD:${originalPath}`, '--'])
    } else if (!request.staged) {
      const entries = (await git(repo, ['ls-files', '--stage', '-z', '--', originalPath])).split('\0')
      const index = entries.find(entry => /^[0-7]+ \w+ 0\t/.test(entry)) ?? entries.find(entry => /^[0-7]+ \w+ 2\t/.test(entry))
      if (index && !index.startsWith('160000 ')) {
        const stage = index.split('\t', 1)[0].at(-1)
        original = await git(repo, ['show', `:${stage === '0' ? '' : `${stage}:`}${originalPath}`, '--'])
      }
    }
    if (request.staged && request.indexOnly === true) {
      const entries = await git(repo, ['ls-files', '--stage', '-z', '--', request.path])
      const modified = /^[0-7]+ \w+ 0\t/.test(entries) && !entries.startsWith('160000 ')
        ? await git(repo, ['show', `:${request.path}`, '--']) : ''
      return { original: textContent(original), modified: textContent(modified) }
    }
    const info = await fileInfo(file)
    if (info && ((!info.isFile() && !info.isSymbolicLink()) || info.size > maxBuffer)) throw new Error(t('main:diffUnavailable'))
    const modified = info?.isSymbolicLink() ? await readlink(file) : info ? await readFile(file, 'utf8') : ''
    return { original: textContent(original), modified: textContent(modified) }
  })
}
