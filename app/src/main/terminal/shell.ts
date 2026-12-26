// 터미널 셸: PowerShell 7(pwsh)이 있으면 그것, 없으면 Windows PowerShell. 한글이 깨지지 않게 UTF-8로 맞춘다.
import { existsSync, readlinkSync } from 'node:fs'
import path from 'node:path'
import { log, logOpSync } from '../log'

/** 입출력을 UTF-8로(chcp 65001과 같은 효과). 사용자 프로필은 그대로 읽는다 */
export const UTF8_SETUP = '[Console]::InputEncoding=[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $OutputEncoding=[Console]::OutputEncoding'

export function defaultShell(env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = existsSync,
  readlink: (file: string) => string = file => readlinkSync(file, 'utf8')): { file: string; args: string[] } {
  return logOpSync('terminal', 'detect shell', () => {
    const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)
    const candidates: { file: string; reason: string }[] = []
    for (const root of new Set([env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)']].filter((v): v is string => !!v))) {
      candidates.push({ file: path.join(root, 'PowerShell', '7', 'pwsh.exe'), reason: 'PowerShell 7 install' })
    }
    if (env.LOCALAPPDATA) candidates.push({ file: path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe'), reason: 'Store PowerShell 7 alias' })
    candidates.push(...dirs.map(d => ({ file: path.join(d, 'pwsh.exe'), reason: 'PowerShell 7 on PATH' })))
    for (const candidate of candidates) {
      let file: string | undefined
      try {
        if (exists(candidate.file)) file = candidate.file
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EACCES') throw e
      }
      if (!file) {
        // Store 실행 별칭은 stat이 EACCES여도 readlink로 실제 실행 파일을 찾을 수 있다.
        try {
          const target = path.resolve(path.dirname(candidate.file), readlink(candidate.file))
          if (exists(target)) file = target
        } catch { /* 별칭이나 접근 가능한 대상이 없으면 다음 후보를 확인한다. */ }
      }
      if (file) {
        log.info('terminal', `shell selected ${file}: ${candidate.reason}${file !== candidate.file ? ' (resolved target)' : ''}`)
        return { file, args: ['-NoLogo', '-NoExit', '-Command', UTF8_SETUP] }
      }
    }
    const file = dirs.map(d => path.join(d, 'powershell.exe')).find(exists) ?? 'powershell.exe'
    log.info('terminal', `shell selected ${file}: PowerShell 7 unavailable; Windows PowerShell fallback`)
    return { file, args: ['-NoLogo', '-NoExit', '-Command', UTF8_SETUP] }
  })
}

/** 터미널 프로그램에 주는 환경: 색·UTF-8 */
export function terminalEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
  delete next.ELECTRON_RUN_AS_NODE
  return next
}
