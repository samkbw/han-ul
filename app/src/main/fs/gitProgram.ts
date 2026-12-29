import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { isInside } from '../projects/paths'
import { gitMissing } from './gitMissing'
import { realFs, realFsp } from './realFs'

const exec = promisify(execFile)
let cached: { search: string; file: string } | undefined

export function gitProgram(root?: string): string {
  const search = process.env.PATH ?? ''
  if (cached?.search === search && (!root || !isInside(root, cached.file))) return cached.file
  const windows = process.platform === 'win32'
  for (const dir of search.split(path.delimiter)) {
    if (!path.isAbsolute(dir) || (windows && !/^[a-z]:[\\/]/i.test(dir))) continue
    const candidate = path.join(dir, windows ? 'git.exe' : 'git')
    if (root && isInside(root, candidate)) continue
    try {
      const file = realFs.realpathSync.native(candidate)
      if ((root && isInside(root, file)) || !realFs.statSync(file).isFile()) continue
      realFs.accessSync(file, realFs.constants.X_OK)
      cached = { search, file }
      return file
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    }
  }
  throw gitMissing({ code: 'ENOENT' })
}

export function gitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT']) {
    delete (env as NodeJS.ProcessEnv)[key]
  }
  return env
}

const defaults = ['-c', 'core.fsmonitor=false', '--literal-pathspecs']

type Snapshot = { files: Map<string, string | undefined>; overrides: string[] }
const snapshots = new Map<string, Snapshot>()
const pending = new Map<string, Promise<string[]>>()

async function stamp(file: string): Promise<string | undefined> {
  try {
    const s = await realFsp.stat(file, { bigint: true })
    return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

async function filterOverrides(cwd: string): Promise<string[]> {
  const old = snapshots.get(cwd)

  if (old && (await Promise.all([...old.files].map(async ([file, before]) => await stamp(file) === before))).every(Boolean)) {
    snapshots.delete(cwd)
    snapshots.set(cwd, old)
    return old.overrides
  }

  snapshots.delete(cwd)
  // Git 2.26+; never run status/diff if scope discovery fails.
  const { stdout } = await exec(gitProgram(cwd), [...defaults, 'config', '--show-scope', '--show-origin', '--null', '--name-only', '--list'],
    { cwd, env: gitEnv(), windowsHide: true, timeout: 10_000, maxBuffer: 8 * 1024 * 1024 })
  const fields = stdout.split('\0')
  const names = new Set<string>(), origins = new Set<string>()
  let includes = 0, worktree = false
  for (let i = 0; i < fields.length - 1; i += 3) {
    const scope = fields[i], origin = fields[i + 1], key = fields[i + 2]
    if (scope !== 'local' && scope !== 'worktree') continue
    if (!origin.startsWith('file:')) throw new Error('Unknown Git config origin')
    if (scope === 'worktree') worktree = true
    origins.add(origin.slice(5))
    if (/^include(if\..+)?\.path$/i.test(key)) includes++
    if (/^filter\.[\s\S]+\.(clean|process|required)$/i.test(key)) names.add(key)
  }
  const overrides = [...names].flatMap(key => {
    if (key.includes('=')) throw new Error('Cannot safely override Git filter name containing =')
    return ['-c', key + (key.endsWith('.required') ? '=false' : '=')]
  })
  // An absent or empty include has no origin to watch.
  if (origins.size <= includes + Number(worktree)) return overrides
  const files = new Map<string, string | undefined>()
  // Relative Git origins are rooted at the worktree, even for a nested cwd.
  let root = cwd
  for (;;) {
    const dot = path.join(root, '.git'), value = await stamp(dot)
    files.set(dot, value)
    if (value) break
    if (path.dirname(root) === root) return overrides
    root = path.dirname(root)
  }
  for (const origin of origins) {
    const file = path.resolve(root, origin), value = await stamp(file)
    if (!value) return overrides
    files.set(file, value)
  }
  snapshots.set(cwd, { files, overrides })
  if (snapshots.size > 128) snapshots.delete(snapshots.keys().next().value!)
  return overrides
}

function filters(cwd: string): Promise<string[]> {
  const active = pending.get(cwd)
  if (active) return active
  const result = filterOverrides(cwd).finally(() => pending.delete(cwd))
  pending.set(cwd, result)
  return result
}

export async function gitQuery(cwd: string, args: string[]): Promise<string[]> {
  const [command, ...rest] = args
  const overrides = command === 'status' || command === 'diff' ? await filters(cwd) : []
  const flags = command === 'diff' || command === 'show' ? ['--no-ext-diff', '--no-textconv'] : []
  return [...defaults, ...overrides, '--no-optional-locks', command, ...flags, ...rest]
}
