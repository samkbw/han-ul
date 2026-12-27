import en_common from './locales/en/common.json'
import en_ai from './locales/en/ai.json'
import en_schedule from './locales/en/schedule.json'
import en_messenger from './locales/en/messenger.json'
import en_notify from './locales/en/notify.json'
import en_update from './locales/en/update.json'
import en_settings from './locales/en/settings.json'
import en_rules from './locales/en/rules.json'
import en_chat from './locales/en/chat.json'
import en_workspace from './locales/en/workspace.json'
import en_menu from './locales/en/menu.json'
import en_main from './locales/en/main.json'
import ko_common from './locales/ko/common.json'
import ko_ai from './locales/ko/ai.json'
import ko_schedule from './locales/ko/schedule.json'
import ko_messenger from './locales/ko/messenger.json'
import ko_notify from './locales/ko/notify.json'
import ko_update from './locales/ko/update.json'
import ko_settings from './locales/ko/settings.json'
import ko_rules from './locales/ko/rules.json'
import ko_chat from './locales/ko/chat.json'
import ko_workspace from './locales/ko/workspace.json'
import ko_menu from './locales/ko/menu.json'
import ko_main from './locales/ko/main.json'

export const resources = {
  en: {
    common: en_common,
    ai: en_ai,
    schedule: en_schedule,
    messenger: en_messenger,
    notify: en_notify,
    update: en_update,
    settings: en_settings,
    rules: en_rules,
    chat: en_chat,
    workspace: en_workspace,
    menu: en_menu,
    main: en_main,
  },
  ko: {
    common: ko_common,
    ai: ko_ai,
    schedule: ko_schedule,
    messenger: ko_messenger,
    notify: ko_notify,
    update: ko_update,
    settings: ko_settings,
    rules: ko_rules,
    chat: ko_chat,
    workspace: ko_workspace,
    menu: ko_menu,
    main: ko_main,
  },
}

export type Messages = Record<string, Record<string, string>>
export type LanguagePacks = Record<string, Messages>
