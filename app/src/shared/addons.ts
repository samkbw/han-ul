// 애드온 하나 = userData/addons/<id>/ 폴더 하나. 본체·화면·AI 도구가 함께 쓰는 형식과 검사.
import { t } from './i18n'
export { ADDONS_EVENT, ADDON_INPUT_EVENT } from './channels'

export const ADDON_FORMAT = 1
export const ADDON_KINDS = ['page', 'script', 'prompt', 'link', 'file'] as const
export const ADDON_SCRIPT_TYPES = ['.js', '.cjs', '.mjs', '.ps1', '.py'] as const
export const ADDON_NAME_LIMIT = 200
export const ADDON_MANIFEST = 'addon.json'
export const ADDON_EXPORT_EXTENSION = 'hanul-addon'

export type AddonKind = typeof ADDON_KINDS[number]
/** 이 애드온이 쓰는 것. 여기에 없는 것은 실행 중에 거절한다 */
export interface AddonUses {
  mcp: { server: string; tool: string }[]
  scripts: string[]
  web: string[]
  sendToAI: boolean
}
export interface AddonManifest {
  format: typeof ADDON_FORMAT
  name: string
  description: string
  usage?: string
  caution?: string
  card?: { columns: 1 | 2 | 3 | 4; height?: number; css: string }
  /** 이모지 하나. 비우면 종류별 기본 그림 */
  icon: string
  kind: AddonKind
  /** page·script가 여는 파일 */
  entry?: string
  /** prompt 글·스킬 이름, link 주소, file 경로 */
  content?: string
  skill?: boolean
  uses: AddonUses
}
export interface AddonFile { path: string; content: string }
export interface AddonDraft { manifest: AddonManifest; files: AddonFile[] }

export interface Addon extends AddonManifest {
  id: string
  request?: string
  updatedAt?: number
  createdAt: number
  position: number
  /** 내용이 바뀌면 달라진다. 열린 화면을 다시 읽을지 이 값으로 정한다 */
  revision: string
  /** 실행 전에 사용자 허용이 필요한지(내용이 바뀌면 다시 필요해진다) */
  needsApproval: boolean
  /** 남에게 받아 가져온 애드온인지(항상 허용에서 빠진다) */
  imported: boolean
}
/** 폴더는 있는데 읽을 수 없는 애드온 */
export interface BrokenAddon { id: string; error: string }
export interface AddonList { items: Addon[]; broken: BrokenAddon[] }
/** 대화 안 확인 카드 */
export interface AddonProposal extends AddonManifest {
  id: string
  /** 고치기일 때 원래 애드온 */
  testing?: string[]
  tests?: Record<string, boolean>
  addonId?: string
  files: { path: string; bytes: number }[]
}
export interface AddonRunResult { output: string; error: string; exitCode: number | null; stopped: boolean }
/** 화면이 받는 "입력창에 넣기·바로 보내기" */
export interface AddonInput { addonId: string; text: string; send: boolean }

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const invalid = (field: string): Error => new Error(t('main:addonInvalid', { field }))

export function addonName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > ADDON_NAME_LIMIT) throw invalid('name')
  return value.trim()
}

/** 폴더 안 상대 경로만 받는다. Windows에서 다른 뜻이 되는 이름(콜론·예약어·끝의 점과 공백)도 거절한다 */
export function addonPath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 240) throw invalid('path')
  const parts = value.replaceAll('\\', '/').split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[<>:"|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)) throw invalid('path')
  }
  const result = parts.join('/')
  if (result.toLowerCase() === ADDON_MANIFEST) throw invalid('path')
  return result
}

export const isAddonScript = (file: string): boolean => ADDON_SCRIPT_TYPES.some(type => file.toLowerCase().endsWith(type))

function uses(value: unknown): AddonUses {
  if (value === undefined) return { mcp: [], scripts: [], web: [], sendToAI: false }
  if (!record(value)) throw invalid('uses')
  const { mcp = [], scripts = [], web = [], sendToAI = false } = value
  if (!Array.isArray(mcp) || !Array.isArray(scripts) || !Array.isArray(web) || typeof sendToAI !== 'boolean') throw invalid('uses')
  return {
    mcp: mcp.map(item => {
      if (!record(item) || typeof item.server !== 'string' || !item.server || typeof item.tool !== 'string' || !item.tool) throw invalid('uses.mcp')
      return { server: item.server, tool: item.tool }
    }),
    scripts: scripts.map(item => {
      const file = addonPath(item)
      if (!isAddonScript(file)) throw invalid('uses.scripts')
      return file
    }),
    web: web.map(item => {
      const url = typeof item === 'string' && URL.canParse(item) ? new URL(item) : undefined
      if (url?.protocol !== 'https:' || url.username || url.password) throw invalid('uses.web')
      return url.origin
    }),
    sendToAI
  }
}

export function checkAddonManifest(value: unknown): AddonManifest {
  if (!record(value)) throw invalid('addon')
  if (value.format !== undefined && value.format !== ADDON_FORMAT) throw new Error(t('main:addonFormat'))
  const kind = ADDON_KINDS.find(item => item === value.kind)
  if (!kind) throw invalid('kind')
  const { description = '', icon = '', skill = false } = value
  if (typeof description !== 'string' || description.length > 1000) throw invalid('description')
  if (typeof icon !== 'string' || icon.length > 16) throw invalid('icon')
  if (typeof skill !== 'boolean' || (skill && kind !== 'prompt')) throw invalid('skill')
  const { usage, caution, card } = value
  if (usage !== undefined && (typeof usage !== 'string' || !usage.trim())) throw invalid('usage')
  if (caution !== undefined && (typeof caution !== 'string' || !caution.trim())) throw invalid('caution')
  if (card !== undefined && (!record(card) || ![1,2,3,4].includes(card.columns as number) || typeof card.css !== 'string' ||
    (card.height !== undefined && (typeof card.height !== 'number' || !Number.isInteger(card.height) || card.height < 40 || card.height > 240)))) throw invalid('card.height / columns / css')
  if (card && /app-region/i.test((card.css as string).replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi,
    (_, hex, char) => hex ? String.fromCharCode(parseInt(hex, 16)) : char))) throw invalid('card.css: app-region')
  const base = { ...(usage ? { usage: usage.trim() } : {}), ...(caution ? { caution: caution.trim() } : {}),
    ...(card ? { card: { columns: card.columns, height: card.height, css: card.css } as NonNullable<AddonManifest['card']> } : {}), format: ADDON_FORMAT, name: addonName(value.name), description: description.trim(), icon: icon.trim(), kind, uses: uses(value.uses) } as const
  if (kind === 'page' || kind === 'script') {
    const entry = addonPath(value.entry)
    if (kind === 'page' ? !/\.html?$/i.test(entry) : !isAddonScript(entry)) throw invalid('entry')
    return { ...base, entry }
  }
  if (typeof value.content !== 'string' || !value.content.trim()) throw invalid('content')
  const content = value.content.trim()
  if (kind === 'link' && !(/^https?:\/\//i.test(content) && URL.canParse(content))) throw new Error(t('main:invalidLink'))
  if (kind === 'file' && (!/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(content) || content.includes('\0'))) throw new Error(t('main:filePath'))
  if (skill && /\s|^[$/]/.test(content)) throw new Error(t('main:invalidSkill'))
  return { ...base, content, ...(kind === 'prompt' && skill ? { skill } : {}) }
}

/** 형식과 파일 목록이 서로 맞는지까지 본다. entry·scripts가 가리키는 파일이 있어야 한다 */
export function checkAddonDraft(value: unknown): AddonDraft {
  const manifest = checkAddonManifest(value)
  const input = (value as Record<string, unknown>).files ?? []
  if (!Array.isArray(input)) throw invalid('files')
  const seen = new Set<string>()
  const files = input.map((item): AddonFile => {
    if (!record(item) || typeof item.content !== 'string') throw invalid('files')
    const path = addonPath(item.path)
    if (seen.has(path.toLowerCase())) throw invalid('files')
    seen.add(path.toLowerCase())
    return { path, content: item.content }
  })
  for (const file of [manifest.entry, ...manifest.uses.scripts]) {
    if (file && !files.some(item => item.path === file)) throw new Error(t('main:addonFileMissing', { file }))
  }
  return { manifest, files }
}

/** 실행 전에 무엇을 쓰는지 보여 주고 물어야 하는 애드온. 파일은 프로그램일 수도 있어 경로를 보여 준다 */
export function addonAsks({ kind, uses }: Pick<AddonManifest, 'kind' | 'uses'>): boolean {
  return kind === 'script' || kind === 'file' || uses.mcp.length > 0 || uses.scripts.length > 0 || uses.web.length > 0 || uses.sendToAI
}

export const addonRunsScripts = ({ kind, uses }: Pick<AddonManifest, 'kind' | 'uses'>): boolean => kind === 'script' || uses.scripts.length > 0

/** 저장 카드와 허용 창에 적는 "이 애드온이 쓰는 것" */
export function addonUseLines({ kind, entry, content, uses }: AddonManifest): string[] {
  const scripts = [...new Set([...kind === 'script' && entry ? [entry] : [], ...uses.scripts])]
  return [
    ...scripts.length ? [t('main:addonUsesScripts', { files: scripts.join(', ') })] : [],
    ...kind === 'file' && content ? [t('main:addonOpensFile', { file: content })] : [],
    ...uses.mcp.map(item => t('main:addonUsesMcp', { tool: `${item.server} / ${item.tool}` })),
    ...uses.web.map(origin => t('main:addonUsesWeb', { origin })),
    ...uses.sendToAI ? [t('main:addonUsesAi')] : []
  ]
}
