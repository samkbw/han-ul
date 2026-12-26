// 로그: userData/logs/app-YYYY-MM-DD.log + stdout. 작업은 logOp 로 시작·완료·오류·소요시간을 남긴다.
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

type Level = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'

let logDir: string | null = null

export function initLog(dir: string): void {
  mkdirSync(dir, { recursive: true })
  logDir = dir
}

function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function write(level: Level, module: string, message: string): void {
  const now = new Date()
  const line = `${now.toISOString()} ${level.padEnd(5)} [${module}] ${message}`
  if (level === 'ERROR' || level === 'WARN') process.stderr.write(line + '\n')
  else process.stdout.write(line + '\n')
  if (!logDir) return
  try {
    appendFileSync(join(logDir, `app-${localDate(now)}.log`), line + '\n', 'utf8')
  } catch (e) {
    process.stderr.write(`log write failed: ${String(e)}\n`)
  }
}

export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export const log = {
  debug: (m: string, msg: string) => write('DEBUG', m, msg),
  info: (m: string, msg: string) => write('INFO', m, msg),
  warn: (m: string, msg: string) => write('WARN', m, msg),
  error: (m: string, msg: string) => write('ERROR', m, msg)
}

/** fn 을 실행하며 start / done(ms) / error(ms) 를 남긴다. 오류는 다시 던진다. */
export async function logOp<T>(module: string, name: string, fn: () => T | Promise<T>): Promise<T> {
  const t0 = performance.now()
  write('INFO', module, `${name} start`)
  try {
    const r = await fn()
    write('INFO', module, `${name} done ${Math.round(performance.now() - t0)}ms`)
    return r
  } catch (e) {
    write('ERROR', module, `${name} error ${Math.round(performance.now() - t0)}ms: ${errMsg(e)}`)
    throw e
  }
}

/** 동기 버전 (앱 시작 시 DB 열기 등) */
export function logOpSync<T>(module: string, name: string, fn: () => T): T {
  const t0 = performance.now()
  write('INFO', module, `${name} start`)
  try {
    const r = fn()
    write('INFO', module, `${name} done ${Math.round(performance.now() - t0)}ms`)
    return r
  } catch (e) {
    write('ERROR', module, `${name} error ${Math.round(performance.now() - t0)}ms: ${errMsg(e)}`)
    throw e
  }
}
