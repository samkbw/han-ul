import { resources } from '../../shared/i18n/resources'

const INSTRUCTIONS = [
  'Han-ul language pack. Translate the text on the right side of each line under "messages". Keep the keys on the left side.',
  'Set "code" to a language code such as "fr" or "pt-BR", and "name" to the language name shown in Settings, such as "Français".',
  'Keep placeholders such as {{name}} and tags such as <strong>...</strong> exactly as they are. You can move them within the sentence.',
  'Keys ending in _one and _other are plural forms. Add the forms your language uses (_zero, _two, _few, _many) next to them.',
  'Messages you delete or leave empty appear in English.',
  'Save the file as UTF-8, then add it in Settings > General > Display language.',
  'Guide: https://github.com/samkbw/han-ul/blob/main/TRANSLATING.md'
]

/** Sample file with every English message */
export function packTemplate(): string {
  return JSON.stringify({ instructions: INSTRUCTIONS, code: '', name: '', messages: resources.en }, null, 2) + '\n'
}
