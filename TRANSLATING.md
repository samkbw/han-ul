# Translating Han-ul

[한국어](#한국어)

You can use Han-ul in another language by adding a language pack, a single JSON file. No code is needed.

1. Open **Settings > General > Display language** and select **Create language pack** to save a sample with all English text.
2. Fill in `code` with a language code such as `fr` or `pt-BR`, and `name` with the language name to show in Settings.
3. Translate the text under `messages`. Keep the keys on the left.
   - Keep placeholders such as `{{name}}` and tags such as `<strong>…</strong>` exactly as they are. You can move them within the sentence.
   - Keys ending in `_one` and `_other` are plural forms. Add the forms your language uses (`_zero`, `_two`, `_few`, `_many`).
4. Save the file as UTF-8 (up to 2 MB) and select **Add language pack**. If something is wrong, Han-ul lists what to fix.
5. Choose your language in the list and restart Han-ul.

Good to know

- Text that is missing or empty appears in English. This includes text added in newer versions of Han-ul. To translate it, save a new sample, update your file and add it again.
- English and Korean are built in and cannot be replaced.
- Language packs do not apply to the installer or the Windows right-click menu.

## 한국어

언어 팩(JSON 파일 하나)을 추가하면 한울을 다른 언어로 쓸 수 있습니다. 코드는 필요 없습니다.

1. **설정 > 일반 > 표시 언어**에서 **언어 팩 만들기**를 눌러 영어 문구가 모두 든 견본을 저장합니다.
2. `code`에 `fr`, `pt-BR` 같은 언어 코드를, `name`에 설정에 보일 언어 이름을 적습니다.
3. `messages` 아래 문구를 번역합니다. 왼쪽 키는 그대로 둡니다.
   - `{{name}}` 같은 자리표시자와 `<strong>…</strong>` 같은 태그는 그대로 둡니다. 문장 안에서 위치는 옮겨도 됩니다.
   - `_one`, `_other`로 끝나는 키는 복수형입니다. 언어에 필요한 형태(`_zero`, `_two`, `_few`, `_many`)를 더할 수 있습니다.
4. UTF-8로 저장하고(2MB까지) **언어 팩 추가**를 누릅니다. 문제가 있으면 고칠 곳을 알려 줍니다.
5. 목록에서 언어를 고르고 한울을 다시 시작합니다.

알아 두기

- 없거나 비어 있는 문구는 영어로 보입니다. 한울 새 버전에서 추가된 문구도 마찬가지입니다. 번역하려면 견본을 새로 저장해 파일에 더한 뒤 다시 추가합니다.
- 기본 제공 언어인 영어와 한국어는 바꿀 수 없습니다.
- 설치 화면과 Windows 우클릭 메뉴에는 적용되지 않습니다.
