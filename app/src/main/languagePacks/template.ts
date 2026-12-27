import type { BuiltinLanguage } from '../../shared/i18n/packTypes'
import { resources } from '../../shared/i18n/resources'

const INSTRUCTIONS = [
  'Han-ul language pack. Translate the text on the right side of each line under "messages". Keep the keys on the left side.',
  'To customize English or Korean, keep the original code (en or ko) and name. Edit only the messages you want to change. Deleted or empty messages use the original text in that language.',
  'For a new language, replace "code" with a language code such as "fr" or "pt-BR", and "name" with the name shown in Settings, such as "Français". Missing or empty messages use English.',
  'Keep placeholders such as {{name}} and tags such as <strong>...</strong> exactly as they are. You can move them within the sentence.',
  'Plural keys end in _one or _other. You can add the forms your language uses (_zero, _two, _few, _many).',
  'Save the file as UTF-8, then select Add language pack in Settings > General > Create a language pack. Choose the display language in Settings > General > Language and restart Han-ul. Delete the pack to restore the original text.',
  'Guide: https://github.com/samkbw/han-ul/blob/main/TRANSLATING.md'
]

const KOREAN_INSTRUCTIONS = [
  '한울 언어팩입니다. "messages" 아래 왼쪽 키는 그대로 두고 오른쪽 문구를 수정하세요.',
  '한국어·영어 문구를 바꾸려면 파일의 code(ko 또는 en)와 name을 그대로 두고 바꿀 문구만 고치세요. 지우거나 비워 둔 문구는 같은 언어의 기본 문구로 표시됩니다.',
  '새 언어를 추가하려면 code에 fr, pt-BR 같은 언어 코드를, name에 설정에 표시할 이름을 적고 문구를 번역하세요. 없거나 빈 문구는 영어로 표시됩니다.',
  '{{name}} 같은 자리표시자와 <strong>...</strong> 같은 태그는 그대로 두세요. 문장 안에서 위치는 옮길 수 있습니다.',
  '복수형 키는 _other 등으로 끝납니다. 언어에 필요한 형태(_one, _zero, _two, _few, _many)를 더할 수 있습니다.',
  'UTF-8로 저장한 뒤 설정 > 일반 > 언어팩 만들기에서 언어팩 추가를 누르고 설정 > 일반 > 언어에서 표시 언어를 골라 한울을 다시 시작하세요. 팩을 삭제하면 기본 문구로 돌아갑니다.'
]

export function packTemplate(code: BuiltinLanguage, name: string): string {
  const instructions = code === 'ko' ? KOREAN_INSTRUCTIONS : INSTRUCTIONS
  return JSON.stringify({ instructions, code, name, messages: resources[code] }, null, 2) + '\n'
}
