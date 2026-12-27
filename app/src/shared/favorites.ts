import { i18n, t } from './i18n'
export const FAVORITE_FORMS = {
  method: { get label() { return t('main:method') }, icon: '📝', action: 'input', contentError: (value: string, skill: boolean) =>
    skill && /\s|^[$/]/.test(value) ? t('main:invalidSkill') : undefined },
  app: { get label() { return t('main:miniApp') }, icon: '📊', action: 'app', contentError: null },
  link: { get label() { return t('main:link') }, icon: '🌐', action: 'link', contentError: (value: string) =>
    /^https?:\/\//i.test(value) && URL.canParse(value) ? undefined : t('main:invalidLink') },
  file: { get label() { return t('main:file') }, icon: '📄', action: 'file', contentError: (value: string) =>
    /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(value) && !value.includes('\0') ? undefined : t('main:filePath') }
} as const

export type FavoriteForm = keyof typeof FAVORITE_FORMS
export interface FavoriteDraft {
  title: string
  form: FavoriteForm
  content: string
  skill: boolean
}
export interface Favorite extends Omit<FavoriteDraft, 'form'> {
  form: string // DB에 이전 형태가 남아 있을 수 있다.
  id: string
  conversationId: string
  createdAt: number
  position: number
}
export interface FavoriteProposal extends FavoriteDraft {
  id: string
}
export const FAVORITES_EVENT = 'favorites.changed'
export let FAVORITE_REQUEST: string
function updateFavoriteRequest() {
  FAVORITE_REQUEST = t('main:favoriteRequest')
}
i18n.on('languageChanged', updateFavoriteRequest)
if (i18n.isInitialized) updateFavoriteRequest()
export const FAVORITE_TITLE_LIMIT = 200

export function isFavoriteForm(value: unknown): value is FavoriteForm {
  return typeof value === 'string' && Object.hasOwn(FAVORITE_FORMS, value)
}

export function favoriteTitle(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > FAVORITE_TITLE_LIMIT) {
    throw new Error(t('main:favoriteTitle'))
  }
  return value.trim()
}

export function checkFavoriteDraft(input: unknown): FavoriteDraft {
  if (!input || typeof input !== 'object') throw new Error(t('main:favoriteContent'))
  const { title, form, content, skill = false } = input as Record<string, unknown>
  if (!isFavoriteForm(form)) throw new Error(t('main:favoriteForm'))
  if (typeof content !== 'string' || !content.trim()) throw new Error(t('main:favoriteContent'))
  const value = content.trim()
  if (typeof skill !== 'boolean' || (skill && form !== 'method')) {
    throw new Error(t('main:invalidSkill'))
  }
  const error = FAVORITE_FORMS[form].contentError?.(value, skill)
  if (error) throw new Error(error)
  return { title: favoriteTitle(title), form, content: value, skill }
}

export function favoriteAction({ form, content, skill }: Pick<Favorite, 'form' | 'content' | 'skill'>) {
  if (!isFavoriteForm(form)) throw new Error(t('main:unsupportedFavorite'))
  return { type: FAVORITE_FORMS[form].action, content, skill }
}
