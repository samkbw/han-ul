/// <reference types="electron-vite/node" />
import { t } from '../../shared/i18n'
import { app } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { copyFile, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { log, errMsg } from '../log'
import { replaceJournal, withJournalLock } from './journal'

import { discardStage, prepareStage } from './stagePreparation'
import { readJournal, reconcileStage, stageComplete, type StageState } from './stageState'

const execute = promisify(execFile)
const directory = () => join(process.env.LOCALAPPDATA!, 'han-ul-updater')
const stateFile = () => join(directory(), 'staged.json')
const installDir = () => dirname(process.execPath)
const saveStage = (state: StageState, file = stateFile()) => replaceJournal(file, JSON.stringify(state))

const powershell = () => join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
async function supportsReplacement(installer: string): Promise<boolean> {
  const { stdout } = await execute(powershell(), ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference = 'Stop'; [Diagnostics.FileVersionInfo]::GetVersionInfo($env:HANUL_INSTALLER).Comments"],
  { windowsHide: true, env: { ...process.env, HANUL_INSTALLER: installer } })
  return stdout.trim() === 'Han-ul staged update protocol 2'
}
async function readLockedStage(file: string, probeFolder?: string, installed?: { dir: string, version: string }, onBusy?: () => void) {
  const state = withJournalLock(() => installed
    ? reconcileStage(file, installed.dir, installed.version) : readJournal(file), probeFolder)
  if (state !== undefined) return state
  onBusy?.()
  const started = performance.now()
  log.info('update', '업데이트 상태 잠금 대기 시작')
  const { default: createWorker } = await import('./stageReader?nodeWorker')
  const result = await new Promise<StageState | null>((resolve, reject) => {
    const worker = createWorker({ workerData: { file, probeFolder, installed } })
    worker.once('message', ({ state }) => resolve(state))
    worker.once('error', reject)
    worker.once('exit', code => reject(new Error('Update state reader exited: ' + code)))
  })
  log.info('update', '업데이트 상태 잠금 대기 완료 ' + Math.round(performance.now() - started) + 'ms')
  return result
}

export async function readStage(onBusy?: () => void): Promise<StageState | undefined> {
  if (!app.isPackaged || process.platform !== 'win32' || !process.env.LOCALAPPDATA) return
  try {
    return (await readLockedStage(stateFile(), undefined, { dir: installDir(), version: app.getVersion() }, onBusy)) ?? undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('update', errMsg(error))
  }
}
export async function stageUpdate(installer: string, version: string): Promise<boolean> {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return false
  if ([process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.ProgramW6432].some(root =>
    root && installDir().toLowerCase().startsWith(root.toLowerCase() + '\\'))) return false
  // The registered uninstall command identifies the scope, including custom user install locations.
  const result = await execute(powershell(), ['-NoProfile', '-NonInteractive', '-Command',
    "Get-ChildItem -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' | Where-Object { $_.GetValue('UninstallString') -eq $env:HANUL_UNINSTALL_COMMAND } | ForEach-Object { 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + $_.PSChildName }"],
  { windowsHide: true, env: { ...process.env, HANUL_UNINSTALL_COMMAND: '"' + join(installDir(), 'Uninstall Han-ul.exe') + '" /currentuser' } })
  const registryKey = result.stdout.trim()
  if (!registryKey) return false
  if (registryKey.includes('\n')) throw new Error('Multiple uninstall registrations')
  if (!await supportsReplacement(installer)) throw new Error(t('update:unsupported'))
  const next = installDir() + '.new'
  const pending: StageState = { installDir: installDir(), registryKey, version, installerPath: installer, phase: 'staging', reason: '' }
  const start = performance.now()
  let started = false
  const finish = (phase: string, reason = '') => {
    const saved = withJournalLock(() => {
      pending.phase = phase
      pending.reason = reason
      // 실패는 앱이 바로 알리므로 다음 실행에서 다시 알리지 않는다.
      if (phase === 'failed') pending.notified = true
      saveStage(pending)
      return true
    })
    if (!saved) throw new Error(t('update:busy'))
  }
  try {
    const preparation = await prepareStage(stateFile(), pending, app.getVersion(), () => {
      mkdirSync(directory(), { recursive: true })
      saveStage(pending)
      started = true
      log.info('update', '미리 설치 시작 ' + version)
      const child = spawn(installer, ['/S', '--stage=' + next], { windowsHide: true, stdio: 'ignore' })
      const completed = new Promise<void>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', code => code === 0 ? resolve() : reject(new Error('Staging installer exit=' + code)))
      })
      pending.installerPid = child.pid
      try { saveStage(pending) }
      catch (error) {
        // Let the extractor finish before reporting failure and making another install available.
        return completed.then(() => { throw error }, () => { throw error })
      }
      return completed
    })
    if (preparation === true) return true
    if (!stageComplete(pending)) throw new Error('Staged files missing')
  } catch (error) {
    if (started) {
      try { finish('failed', errMsg(error)) }
      catch (stateError) { log.warn('update', '미리 설치 실패 기록 오류: ' + errMsg(stateError)) }
    }
    log.error('update', '미리 설치 실패 ' + Math.round(performance.now() - start) + 'ms: ' + errMsg(error))
    throw error
  }
  finish('ready')
  log.info('update', '미리 설치 완료 ' + Math.round(performance.now() - start) + 'ms')
  return true
}
/** 더 새 버전을 받기 전에 준비된 미리 설치를 버린다. 다른 곳이 상태를 쓰는 중이면 false */
export function discardReadyStage(): boolean {
  const start = performance.now()
  try {
    if (!withJournalLock(() => { discardStage(stateFile(), installDir()); return true })) throw new Error(t('update:busy'))
    log.info('update', '준비된 미리 설치 버림 ' + Math.round(performance.now() - start) + 'ms')
    return true
  } catch (error) {
    log.warn('update', '준비된 미리 설치 버리기 실패: ' + errMsg(error))
    return false
  }
}
/**
 * 받은 설치 파일을 다음 차등 다운로드의 비교 기준(installer.exe)으로 둔다. electron-updater는 받을 때마다 짝인 current.blockmap을 바꾸는데,
 * 일반 설치만 installer.exe를 바꾸므로 교체 방식에서는 앱이 맞춘다(공식 MacUpdater의 update.zip과 같은 방식).
 */
export async function keepComparisonInstaller(installer: string, folder = directory()): Promise<void> {
  const start = performance.now()
  const file = join(folder, 'installer.exe')
  try {
    await copyFile(installer, file + '.tmp')
    await rename(file + '.tmp', file)
    log.info('update', '비교용 설치 파일 갱신 ' + Math.round(performance.now() - start) + 'ms')
  } catch (error) { log.warn('update', '비교용 설치 파일 갱신 오류(다음에는 전체를 받음): ' + errMsg(error)) }
}
// 실패 알림을 한 번만 띄우도록 같은 실패 기록에 알림 표시를 남긴다.
export function markFailureNotified(failed: StageState): void {
  if (!app.isPackaged || process.platform !== 'win32' || !process.env.LOCALAPPDATA) return
  try {
    withJournalLock(() => {
      const current = readJournal(stateFile())
      if (current.phase === 'failed' && JSON.stringify(current) === JSON.stringify(failed)) saveStage({ ...current, notified: true })
    })
  } catch (error) { log.warn('update', '실패 알림 기록 오류: ' + errMsg(error)) }
}
// 교체는 미리 설치에 쓴 설치 파일(설치 폴더 밖 updater 폴더)의 교체 모드가 한다.
// electron-updater가 설치 파일을 띄우는 방식(detached·stdio ignore·unref)과 같게 띄우고, 프로세스 시작을 확인한 뒤 앱을 끝낸다.
// announced: 시작에 실패하면 앱이 바로 알리는지. 아니면 다음 실행에서 알린다.
export async function launchReplacement(restart: boolean, announced = true, folder = directory(), probe = false): Promise<boolean> {
  const journal = join(folder, 'staged.json')
  const start = performance.now()
  log.info('update', '교체 설치 파일 실행 요청')
  let state: StageState | undefined
  try {
    const expected = await readLockedStage(journal, probe ? folder : undefined)
    if (!expected) throw new Error(t('update:missingState'))
    state = expected
    const installer = expected.installerPath
    if (!installer || !existsSync(installer)) throw new Error(t('update:missingReplacement'))
    const unchanged = (current: StageState) => JSON.stringify(current) === JSON.stringify(expected)
    if (!await supportsReplacement(installer)) {
      const discarded = withJournalLock(() => {
        if (!unchanged(readJournal(journal))) throw new Error(t('update:cleanupFailed'))
        discardStage(journal, probe ? expected.installDir : installDir())
        return true
      }, probe ? folder : undefined)
      if (!discarded) throw new Error(t('update:busy'))
      log.warn('update', '교체 프로토콜 2 미지원: 미리 설치를 정리하고 일반 업데이트로 전환 ' +
        expected.version + ' ' + Math.round(performance.now() - start) + 'ms')
      return false
    }
    const quote = (value: string) => '"' + value + '"'
    const args = ['/S', '--replace-staged=' + quote(journal), '--install-dir=' + quote(expected.installDir),
      '--version=' + quote(expected.version), '--uninstall-key=' + quote(expected.registryKey), '--initiator=' + process.pid]
    if (expected.installerPid) args.push('--installer-pid=' + expected.installerPid)
    if (restart) args.push('--restart')
    if (probe) args.push('--probe')
    // 경로에 공백·한글이 있어도 NSIS GetOptions가 읽도록 값만 따옴표로 묶어 그대로 넘긴다.
    const child = withJournalLock(() => {
      if (!unchanged(readJournal(journal))) throw new Error(t('update:stateChanged'))
      return spawn(installer, args,
        { detached: true, stdio: 'ignore', windowsVerbatimArguments: true, argv0: quote(installer) })
    }, probe ? folder : undefined)
    if (!child) throw new Error(t('update:busy'))
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('spawn', resolve)
    })
    child.unref()
    log.info('update', '교체 설치 파일 시작 확인 pid=' + child.pid + ' ' + Math.round(performance.now() - start) + 'ms')
    return true
  } catch (error) {
    log.error('update', '교체 설치 파일 시작 실패 ' + Math.round(performance.now() - start) + 'ms: ' + errMsg(error))
    try {
      withJournalLock(() => {
        const current = readJournal(journal)
        if (current.phase === 'ready' && JSON.stringify(current) === JSON.stringify(state)) {
          current.phase = 'failed'
          current.reason = errMsg(error)
          current.notified = announced
          saveStage(current, journal)
        }
      }, probe ? folder : undefined)
    } catch (stateError) { log.warn('update', '교체 실패 기록 오류: ' + errMsg(stateError)) }
    throw error
  }
}
