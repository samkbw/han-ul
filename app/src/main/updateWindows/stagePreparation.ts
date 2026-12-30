import { t } from '../../shared/i18n'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { errMsg, log } from '../log'
import { withJournalLock } from './journal'
import { readJournal, reconcileStage, stageComplete, type StageState } from './stageState'

// PID 기록 전에는 --stage 대상과 설치 파일 경로로 준비 프로그램을 찾는다.
async function waitForInstaller(state: StageState): Promise<void> {
  const start = performance.now()
  log.info('update', '이전 미리 설치 종료 확인 시작 ' + state.version)
  const script = String.raw`
$ErrorActionPreference = 'Stop'
if ($env:HANUL_STAGE_PID) {
  $ids = @([int]$env:HANUL_STAGE_PID)
} else {
  $target = [regex]::Escape($env:HANUL_STAGE_DIR)
  $ids = @(Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -match ('(?:^|\s)"?--stage="?' + $target + '"?(?:\s|$)') -and
    (!$env:HANUL_STAGE_EXE -or $_.ExecutablePath -eq $env:HANUL_STAGE_EXE)
  } | ForEach-Object ProcessId)
}
foreach ($number in $ids) {
  try { $process = [Diagnostics.Process]::GetProcessById($number) }
  catch [ArgumentException] { continue }
  try {
    $null = $process.Handle
    if (!$env:HANUL_STAGE_EXE -or $process.MainModule.FileName -eq $env:HANUL_STAGE_EXE) {
      [Console]::WriteLine($number)
      $process.WaitForExit()
    }
  } catch [InvalidOperationException] {
    if (!$process.HasExited) { throw }
  } finally { $process.Dispose() }
}
exit 0
`
  const waiting = promisify(execFile)(join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      env: { ...process.env, HANUL_STAGE_PID: state.installerPid?.toString(), HANUL_STAGE_EXE: state.installerPath,
        HANUL_STAGE_DIR: state.installDir + '.new' }
    })
  waiting.child.stdout?.on('data', (pid: string) => log.info('update', '미리 설치 종료 대기 pid=' + pid.trim()))
  await waiting
  log.info('update', '이전 미리 설치 종료 확인 완료 ' + Math.round(performance.now() - start) + 'ms')
}

// Windows Node 24의 rmSync(recursive)는 한글 경로에서 프로세스를 종료시킬 수 있다.
function removeStage(folder: string): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) removeStage(path)
    else unlinkSync(path)
  }
  rmdirSync(folder)
}

/** 준비된 미리 설치를 버린다(잠금 안에서 부른다). 도중에 꺼져도 반만 지운 것이 설치되지 않게 기록부터 지운다. */
export function discardStage(file: string, live: string): void {
  const current = readJournal(file)
  if (current.installDir.toLowerCase() !== live.toLowerCase() || current.phase !== 'ready' || existsSync(live + '.old')) {
    throw new Error(t('update:cleanupFailed'))
  }
  unlinkSync(file)
  // 남은 폴더는 다음 미리 설치가 시작할 때 다시 지운다.
  try { if (existsSync(live + '.new')) removeStage(live + '.new') }
  catch (error) { log.warn('update', '버린 미리 설치 폴더 정리 오류: ' + errMsg(error)) }
}

function previousStage(file: string, live: string): StageState | null {
  if (!existsSync(file)) return null
  try {
    const state = readJournal(file)
    return state.installDir.toLowerCase() === live.toLowerCase() ? state : null
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    log.warn('update', '미리 설치 기록 읽기 실패: ' + error.message)
    return null
  }
}

// 프로세스 대기 동안 mutex를 놓고, 다시 잡은 뒤 같은 기록인지 확인한다.
export async function prepareStage(file: string, pending: StageState, installedVersion: string,
  start: () => Promise<void>, probeFolder?: string): Promise<true | void> {
  const live = pending.installDir
  const next = live + '.new'
  const busy = t('update:busy')
  const prepare = (current: StageState | null) => {
    if ((!current || current.phase === 'staging') && existsSync(live + '.old')) {
      throw new Error('Interrupted replacement requires recovery')
    }
    const state = current && reconcileStage(file, live, installedVersion, current)
    if (state?.phase === 'ready' && state.version === pending.version &&
        state.installerPath === pending.installerPath && stageComplete(state)) return true
    if (state && !['ready', 'failed', 'complete', 'staging'].includes(state.phase)) {
      throw new Error('Interrupted replacement requires recovery')
    }
    if (state) log.info('update', '이전 미리 설치 기록 정리 ' + state.phase + ' ' + state.version)
    if (existsSync(next)) removeStage(next)
    if (existsSync(file)) unlinkSync(file)
    return start()
  }

  const initial = withJournalLock(() => {
    const state = previousStage(file, live)
    return state?.phase === 'staging' ? state : prepare(state)
  }, probeFolder)
  if (initial === undefined) throw new Error(busy)
  if (initial === true || initial instanceof Promise) return initial
  await waitForInstaller(initial)
  const resumed = withJournalLock(() => {
    const current = previousStage(file, live)
    if (JSON.stringify(current) !== JSON.stringify(initial)) throw new Error(busy)
    return prepare(current)
  }, probeFolder)
  if (resumed === undefined) throw new Error(busy)
  return resumed
}
