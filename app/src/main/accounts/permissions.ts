import { t } from '../../shared/i18n'
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parse, modify, applyEdits, type ParseError } from 'jsonc-parser'
import { parse as toml } from 'smol-toml'
import type { Account, ChatPermissionState, Session } from '../adapters/types'
import { log, logOpSync } from '../log'
import { pruneBackups } from '../store/backups'

export interface PermissionSettings { mode: string; sandbox: string; file: string }
/** 대화별 권한 모드(공식 값). Codex '' = Codex 기본값(override 안 보냄) */
export const chatPermissionModes: { claude: readonly string[]; codex: readonly string[] } = {
  claude: ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk'],
  codex: ['', 'untrusted', 'on-request', 'never'],
}
/** 공식 set 명령의 실패 문구(CLI가 준 코드)로 숨길 모드를 고른다. 추측하지 않는다 */
export function unsupportedChatModes(mode: string, message: string): string[] {
  if (/bypass_/.test(message)) return ['bypassPermissions']
  if (/auto_mode_/.test(message)) return ['auto']
  if (/invalid_mode/.test(message)) return [mode]
  return []
}
const modes = ['default', 'manual', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk']
const policies = ['untrusted', 'on-request', 'never']
const sandboxes = ['read-only', 'workspace-write', 'danger-full-access']
export function parseSettingsJson(text: string): any {
  const errors: ParseError[] = []
  const value = parse(text || '{}', errors, { allowTrailingComma: true })
  if (errors.length) throw new Error(t('main:invalidJson'))
  return value
}
export function readSettingsSource(file: string): string {
  try { return readFileSync(file, 'utf8') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}
export function readPermissions(acc: Account): PermissionSettings {
  const file = path.join(acc.home, acc.provider === 'claude' ? 'settings.json' : 'config.toml')
  const text = readSettingsSource(file)
  const config = acc.provider === 'claude' ? parseSettingsJson(text) : toml(text)
  return { file, mode: acc.provider === 'claude' ? config.permissions?.defaultMode ?? 'default'
    : typeof config.approval_policy === 'object' ? JSON.stringify(config.approval_policy) : config.approval_policy ?? '',
    sandbox: acc.provider === 'codex' ? config.sandbox_mode ?? '' : '' }
}
export function backedWrite(file: string, text: string, userData: string): void {
  const backupDir = path.join(userData, 'config-backups')
  mkdirSync(backupDir, { recursive: true })
  const key = createHash('sha256').update(path.resolve(file).toLowerCase()).digest('hex')
  if (existsSync(file) && !readdirSync(backupDir).some(n => n.startsWith(key + '-'))) {
    copyFileSync(file, path.join(backupDir, `${key}-${new Date().toISOString().replace(/[:.]/g, '-')}.bak`))
    pruneBackups(backupDir, n => n.startsWith(key + '-') && /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.bak$/.test(n.slice(key.length + 1)), 'permissions')
  }
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
}
export function editToml(text: string, key: string, value: string): string {
  const parsed = toml(text)
  if (typeof parsed[key] === 'object') {
    let section = false
    text = text.split(/(?<=\n)/).map(line => {
      const header = line.match(/^\s*\[([^\]]+)\]/)
      if (header) {
        section = header[1] === key || header[1].startsWith(key + '.')
        if (section) return line.slice(header[0].length).replace(/^[^#\r\n]*/, '')
      }
      if (section && !/^\s*(?:#|$)/.test(line)) return (line.match(/[ \t]+#[^\r\n]*/)?.[0] ?? '') + (line.endsWith('\r\n') ? '\r\n' : line.endsWith('\n') ? '\n' : '')
      return line
    }).join('')
  }
  const firstTable = text.search(/^\s*\[/m)
  const end = firstTable < 0 ? text.length : firstTable
  const root = text.slice(0, end)
  const pattern = new RegExp(`^([ \\t]*${key}[ \\t]*=[ \\t]*)(?:"[^"\\r\\n]*"|'[^'\\r\\n]*'|\\{[^\\r\\n]*\\})(.*)$`, 'm')
  const changed = pattern.test(root) ? root.replace(pattern, (_all, prefix, suffix) => value ? `${prefix}${JSON.stringify(value)}${suffix}` : suffix.trimStart())
    : value ? `${key} = ${JSON.stringify(value)}${text.includes('\r\n') ? '\r\n' : '\n'}${root}` : root
  const result = changed + text.slice(end)
  toml(result)
  return result
}
export function editSettingsJson(text: string, keys: string[], value: unknown): string {
  parseSettingsJson(text)
  return applyEdits(text || '{}', modify(text || '{}', keys, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' } }))
}
export function savePermissions(acc: Account, mode: string, sandbox: string, userData: string): PermissionSettings {
  return logOpSync('permissions', `save settings ${acc.id}`, () => {
    const current = readPermissions(acc)
    let text = readSettingsSource(current.file)
    if (acc.provider === 'claude') {
      if (!modes.includes(mode)) throw new Error(t('main:choosePermission'))
      text = editSettingsJson(text, ['permissions', 'defaultMode'], mode)
    } else {
      if (!(mode === '' || policies.includes(mode) || mode === current.mode) || !(sandbox === '' || sandboxes.includes(sandbox) || sandbox === current.sandbox)) throw new Error(t('main:choosePermission'))
      if (mode !== current.mode) text = editToml(text, 'approval_policy', mode)
      if (sandbox !== current.sandbox) text = editToml(text, 'sandbox_mode', sandbox)
    }
    backedWrite(current.file, text, userData)
    return readPermissions(acc)
  })
}
/** 실행 중 세션의 권한 모드를 원래 설정 파일 값에 맞춘다(공식 명령). 세션이 쓸 수 없는 값이면 세션 값을 그대로 둔다 */
export async function syncSessionPermission(acc: Account, session: Session): Promise<ChatPermissionState | undefined> {
  const current = await session.readPermissionMode?.()
  if (!current || !session.setPermissionMode) return current
  let file: string
  try { file = readPermissions(acc).mode } catch (e) { log.warn('permissions', `read settings ${acc.id}: ${e instanceof Error ? e.message : String(e)}`); return current }
  if (file === current.mode || !current.modes.includes(file)) return current
  try { return await session.setPermissionMode(file) }
  catch (e) { log.warn('permissions', `sync ${acc.id} -> ${file}: ${e instanceof Error ? e.message : String(e)}`); return session.readPermissionMode?.() }
}
