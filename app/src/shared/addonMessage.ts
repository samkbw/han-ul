import { t } from './i18n'

export function composeAddon(text: string, making: string | null) {
  if (making === null) return text
  return text + '\n\n[Han-ul add-on: ' + (making ? t('workspace:addon_answer') + ' · answerId=' + making :
    t('workspace:addon_chip') + ' · ' + t('workspace:addon_question')) + ']'
}

export function splitAddon(text: string) {
  const marker = text.lastIndexOf('\n\n[Han-ul add-on: ')
  if (marker < 0 || !text.endsWith(']')) return { text }
  return { text: text.slice(0,marker), label: text.slice(marker).includes('answerId=') ? t('workspace:addon_answer') : t('workspace:addon_chip') }
}

/** Official title previews can collapse whitespace and truncate the last line. */
export function addonTitle(title: string) {
  const marker = title.indexOf('[Han-ul add-on: ')
  return marker > 0 ? title.slice(0, marker).trimEnd() || title : title
}
