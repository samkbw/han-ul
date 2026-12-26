// 한울 자체 알림(오른쪽 아래 알림 창)
export interface NoticeItem { id: string; title: string; body: string; urgent?: boolean; action?: string }
export const NOTICE_ITEMS = 'notice.items'
export const NOTICE_THEME = 'notice.theme'
export const NOTICE_CLICK = 'notice.click'
export const NOTICE_CLOSE = 'notice.close'
export const NOTICE_HEIGHT = 'notice.height'
export const NOTICE_READY = 'notice.ready'
/** 마우스를 올리지 않으면 이 시간 뒤 닫는다 */
export const NOTICE_SHOW_MS = 6000
export const NOTICE_MAX = 3
export const NOTICE_WIDTH = 360
