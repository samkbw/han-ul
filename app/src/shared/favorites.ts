export const FAVORITE_FORMS = {
  method: { label: '최종 방법', icon: '📝', action: 'input', contentError: (value: string, skill: boolean) =>
    skill && /\s|^[$/]/.test(value) ? '공식 스킬 이름을 확인해 주세요.' : undefined },
  app: { label: '미니앱', icon: '📊', action: 'app', contentError: null },
  link: { label: '링크', icon: '🌐', action: 'link', contentError: (value: string) =>
    /^https?:\/\//i.test(value) && URL.canParse(value) ? undefined : 'http 또는 https 주소를 입력해 주세요.' },
  file: { label: '파일', icon: '📄', action: 'file', contentError: (value: string) =>
    /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(value) && !value.includes('\0') ? undefined : '파일의 전체 경로를 입력해 주세요.' }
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
export const FAVORITE_REQUEST = '방금 결과를 즐겨찾기로 정리해 줘'
export const FAVORITE_TITLE_LIMIT = 200

export function isFavoriteForm(value: unknown): value is FavoriteForm {
  return typeof value === 'string' && Object.hasOwn(FAVORITE_FORMS, value)
}

export function favoriteTitle(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > FAVORITE_TITLE_LIMIT) {
    throw new Error('즐겨찾기 제목을 확인해 주세요.')
  }
  return value.trim()
}

export function checkFavoriteDraft(input: unknown): FavoriteDraft {
  if (!input || typeof input !== 'object') throw new Error('즐겨찾기 내용을 입력해 주세요.')
  const { title, form, content, skill = false } = input as Record<string, unknown>
  if (!isFavoriteForm(form)) throw new Error('즐겨찾기 형태를 확인해 주세요.')
  if (typeof content !== 'string' || !content.trim()) throw new Error('즐겨찾기 내용을 입력해 주세요.')
  const value = content.trim()
  if (typeof skill !== 'boolean' || (skill && form !== 'method')) {
    throw new Error('공식 스킬 이름을 확인해 주세요.')
  }
  const error = FAVORITE_FORMS[form].contentError?.(value, skill)
  if (error) throw new Error(error)
  return { title: favoriteTitle(title), form, content: value, skill }
}

export function favoriteAction({ form, content, skill }: Pick<Favorite, 'form' | 'content' | 'skill'>) {
  if (!isFavoriteForm(form)) throw new Error('지원이 종료된 즐겨찾기 형태입니다.')
  return { type: FAVORITE_FORMS[form].action, content, skill }
}
