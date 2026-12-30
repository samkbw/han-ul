import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { log } from '../log'
import { replaceJournal } from './journal'

// electron-updater가 설치한 semver를 같은 모듈 위치에서 불러온다.
const updater = createRequire(__filename).resolve('electron-updater')
const semver = createRequire(updater)('semver') as {
  valid(version: string): string | null
  lte(left: string, right: string): boolean
  gt(left: string, right: string): boolean
}
export const newerVersion = (version: string, than: string): boolean =>
  !!semver.valid(version) && !!semver.valid(than) && semver.gt(version, than)

export interface StageState {
  installDir: string
  registryKey: string
  version: string
  phase: string
  reason: string
  installerPath?: string
  installerPid?: number
  // 교체 모드가 Restart Manager로 찾은, 설치 폴더 파일을 사용 중이던 프로세스 목록
  holders?: string
  // 앱이 이 실패를 이미 알렸는지
  notified?: boolean
}
// 앱은 UTF-8, 교체 모드(NSIS)는 BOM이 있는 UTF-16LE로 쓴다.
export const readJournal = (file: string) => {
  const data = readFileSync(file)
  const text = data[0] === 0xff && data[1] === 0xfe ? data.subarray(2).toString('utf16le') : data.toString('utf8')
  const state = JSON.parse(text) as StageState
  if (typeof state?.installDir !== 'string' || typeof state.version !== 'string' || typeof state.phase !== 'string') {
    throw new SyntaxError('Invalid staged update state')
  }
  return state
}
export const stageComplete = (state: StageState): boolean => {
  const next = state.installDir + '.new'
  try {
    return readFileSync(join(next, 'hanul-stage-version'), 'utf8') === state.version &&
      existsSync(join(next, 'Uninstall Han-ul.exe')) &&
      existsSync(join(next, 'Han-ul.exe')) && existsSync(join(next, 'resources', 'app.asar'))
  } catch { return false }
}

export function reconcileStage(file: string, installDir: string, version: string, state = readJournal(file)): StageState | null {
  if (state.installDir.toLowerCase() !== installDir.toLowerCase()) return null
  const obsolete = ['staging', 'ready', 'failed'].includes(state.phase) &&
    (state.version === version || (semver.valid(state.version) && semver.valid(version) && semver.lte(state.version, version)))
  if (obsolete || (state.phase === 'committed' && state.version === version)) {
    state.phase = 'complete'
    state.reason = ''
    replaceJournal(file, JSON.stringify(state))
  } else if (state.phase === 'staging' && stageComplete(state)) {
    state.phase = 'ready'
    replaceJournal(file, JSON.stringify(state))
    log.info('update', '미리 설치 완료 상태 복구 ' + state.version)
  }
  return state
}
