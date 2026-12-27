import { t } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { log, logOpSync } from '../log'

export const DEFAULT_LEAD_MARGIN_PERCENT = 10
export const DEFAULT_TEAMMATE_STOP_PERCENT = 90
export const DEFAULT_WEEKLY_WARN_PERCENT = 80
export const DEFAULT_FREE_ACCOUNTS_FIRST = false
export const DEFAULT_UNLIMITED_ACCOUNTS_FIRST = false
import { i18n } from '../../shared/i18n'
const FRONTMATTER = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m
const NUMBER = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(?:[ \t]+#.*)?$/i

export interface WorkerRules {
  file: string
  leadMarginPercent: number
  teammateStopPercent: number
  weeklyWarnPercent: number
  /** true면 무료 계정 묶음(5시간 창 없음)을 유료 묶음보다 먼저 쓴다 */
  freeAccountsFirst: boolean
  /** true면 한도 없는 계정(API 키, 사용한 만큼 내는 계정)을 구독 계정보다 먼저 쓴다 */
  unlimitedAccountsFirst: boolean
  body: string
}

export type WorkerRulesContent = Omit<WorkerRules, 'file'>

function defaultFile(): string {
  const DEFAULT_FILE = i18n.language === 'ko' ? 'worker-rules.default.md' : 'worker-rules.default.en.md'
  const resources = (process as { resourcesPath?: string }).resourcesPath
  const candidates = [
    ...(resources ? [path.join(resources, DEFAULT_FILE)] : []),
    path.resolve(__dirname, '../../resources', DEFAULT_FILE),
    path.resolve(__dirname, '../../../resources', DEFAULT_FILE)
  ]
  const file = candidates.find(candidate => existsSync(candidate))
  if (!file) throw new Error(t('ai:workerMissing'))
  return file
}

function validPercent(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 100
}

function assertPercent(value: number, label: string): void {
  if (!validPercent(value)) throw new Error(t('ai:percentRange', { label: label }))
}

/** 머리 값 true/false 하나. 그 밖의 값은 undefined */
function readBoolean(values: string[] | undefined): boolean | undefined {
  const value = values?.length === 1 ? /^(true|false)(?:[ \t]+#.*)?$/.exec(values[0])?.[1] : undefined
  return value === undefined ? undefined : value === 'true'
}

export function formatWorkerRules({ leadMarginPercent, teammateStopPercent, weeklyWarnPercent, freeAccountsFirst, unlimitedAccountsFirst, body }: WorkerRulesContent): string {
  return `---\nleadMarginPercent: ${leadMarginPercent}\nteammateStopPercent: ${teammateStopPercent}\nweeklyWarnPercent: ${weeklyWarnPercent}\nfreeAccountsFirst: ${freeAccountsFirst}\nunlimitedAccountsFirst: ${unlimitedAccountsFirst}\n---\n${body}`
}

function readPercent(values: string[] | undefined): number {
  return values?.length === 1 ? Number(NUMBER.exec(values[0])?.[1]) : NaN
}

function ruleFields(header: string): Map<string, string[]> {
  const fields = new Map<string, string[]>()
  for (const line of header.trimEnd().split(/\r?\n/)) {
    const colon = line.indexOf(':')
    const key = colon < 0 ? line : line.slice(0, colon).trimEnd()
    const value = colon < 0 ? '' : line.slice(colon + 1).trim()
    fields.set(key, [...(fields.get(key) ?? []), value])
  }
  return fields
}

export function parseWorkerDraft(text: string): WorkerRulesContent {
  const header = FRONTMATTER.exec(text)
  if (header?.index !== 0) throw new Error(t('ai:draftHeader'))
  const fields = ruleFields(header[1])
  const leadMarginPercent = readPercent(fields.get('leadMarginPercent'))
  const teammateStopPercent = readPercent(fields.get('teammateStopPercent'))
  assertPercent(leadMarginPercent, t('ai:leadMargin'))
  const weeklyWarnPercent = readPercent(fields.get('weeklyWarnPercent'))
  assertPercent(teammateStopPercent, t('ai:stopThreshold'))
  assertPercent(weeklyWarnPercent, t('ai:weeklyThreshold'))
  const freeAccountsFirst = readBoolean(fields.get('freeAccountsFirst'))
  if (freeAccountsFirst === undefined) throw new Error(t('ai:freeBoolean'))
  const unlimitedAccountsFirst = readBoolean(fields.get('unlimitedAccountsFirst'))
  if (unlimitedAccountsFirst === undefined) throw new Error(t('ai:unlimitedBoolean'))
  if (fields.size !== 5) throw new Error(t('ai:draftFields'))
  return { leadMarginPercent, teammateStopPercent, weeklyWarnPercent, freeAccountsFirst, unlimitedAccountsFirst, body: text.slice(header[0].length) }
}

function parseRules(file: string, text: string): WorkerRules {
  const match = FRONTMATTER.exec(text)
  const header = match?.index === 0 ? match : undefined
  const fields = ruleFields(header?.[1] ?? '')
  const margin = readPercent(fields.get('leadMarginPercent'))
  const stop = readPercent(fields.get('teammateStopPercent'))
  const warn = readPercent(fields.get('weeklyWarnPercent'))
  const freeFirst = readBoolean(fields.get('freeAccountsFirst'))
  if (!validPercent(margin)) log.warn('worker-rules', `${file}: 잘못된 leadMarginPercent, 기본값 ${DEFAULT_LEAD_MARGIN_PERCENT}%p 사용`)
  if (fields.has('teammateStopPercent') && !validPercent(stop)) log.warn('worker-rules', `${file}: 잘못된 teammateStopPercent, 기본값 ${DEFAULT_TEAMMATE_STOP_PERCENT}% 사용`)
  if (fields.has('weeklyWarnPercent') && !validPercent(warn)) log.warn('worker-rules', `${file}: 잘못된 weeklyWarnPercent, 기본값 ${DEFAULT_WEEKLY_WARN_PERCENT}% 사용`)
  if (fields.has('freeAccountsFirst') && freeFirst === undefined) log.warn('worker-rules', `${file}: 잘못된 freeAccountsFirst, 기본값 ${DEFAULT_FREE_ACCOUNTS_FIRST} 사용`)
  const unlimitedFirst = readBoolean(fields.get('unlimitedAccountsFirst'))
  if (fields.has('unlimitedAccountsFirst') && unlimitedFirst === undefined) log.warn('worker-rules', `${file}: 잘못된 unlimitedAccountsFirst, 기본값 ${DEFAULT_UNLIMITED_ACCOUNTS_FIRST} 사용`)
  return { file, leadMarginPercent: validPercent(margin) ? margin : DEFAULT_LEAD_MARGIN_PERCENT,
    teammateStopPercent: validPercent(stop) ? stop : DEFAULT_TEAMMATE_STOP_PERCENT,
    weeklyWarnPercent: validPercent(warn) ? warn : DEFAULT_WEEKLY_WARN_PERCENT,
    freeAccountsFirst: freeFirst ?? DEFAULT_FREE_ACCOUNTS_FIRST, unlimitedAccountsFirst: unlimitedFirst ?? DEFAULT_UNLIMITED_ACCOUNTS_FIRST, body: header ? text.slice(header[0].length) : text }
}

export function readWorkerRules(userData: string): WorkerRules {
  const file = path.join(userData, 'worker-rules.md')
  return logOpSync('worker-rules', 'read', () => {
    try { return parseRules(file, readFileSync(file, 'utf8')) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    mkdirSync(userData, { recursive: true })
    try {
      copyFileSync(defaultFile(), file, constants.COPYFILE_EXCL)
      log.info('worker-rules', `created ${file}`)
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    return parseRules(file, readFileSync(file, 'utf8'))
  })
}

function replaceRules(file: string, text: string | Buffer): WorkerRules {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, text, 'utf8')
    renameSync(temp, file)
  } catch (error) {
    try { unlinkSync(temp) }
    catch (cleanup) { if ((cleanup as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('worker-rules', `임시 파일 정리 실패: ${String(cleanup)}`) }
    throw error
  }
  return parseRules(file, text.toString())
}

/** expected: 화면이 읽었던 내용. 그사이 파일이 바뀌었으면(예: 사용량 규칙 적용) 덮어쓰지 않는다 */
export function saveWorkerRules(userData: string, content: WorkerRulesContent, expected?: WorkerRulesContent): WorkerRules {
  return logOpSync('worker-rules', 'save', () => {
    if (expected) {
      const current = readWorkerRules(userData)
      if (current.leadMarginPercent !== expected.leadMarginPercent || current.teammateStopPercent !== expected.teammateStopPercent || current.weeklyWarnPercent !== expected.weeklyWarnPercent || current.freeAccountsFirst !== expected.freeAccountsFirst || current.unlimitedAccountsFirst !== expected.unlimitedAccountsFirst || current.body !== expected.body) throw new Error(t('ai:teamRulesChanged'))
    }
    assertPercent(content.leadMarginPercent, t('ai:leadMargin'))
    assertPercent(content.teammateStopPercent, t('ai:stopThreshold'))
    assertPercent(content.weeklyWarnPercent, t('ai:weeklyThreshold'))
    if (typeof content.freeAccountsFirst !== 'boolean') throw new Error(t('ai:freeChoice'))
    if (typeof content.unlimitedAccountsFirst !== 'boolean') throw new Error(t('ai:unlimitedChoice'))
    if (typeof content.body !== 'string') throw new Error(t('ai:enterTeamRules'))
    return replaceRules(path.join(userData, 'worker-rules.md'), formatWorkerRules(content))
  })
}

export function resetWorkerRules(userData: string): WorkerRules {
  return logOpSync('worker-rules', 'reset', () => replaceRules(path.join(userData, 'worker-rules.md'), readFileSync(defaultFile())))
}
