# Translating Han-ul

[한국어](#한국어)

You can use Han-ul in another language by adding a language pack, a single JSON file. No code is needed.

1. Open **Settings > General > Create a language pack**, choose English or Korean as the sample, then select **Download sample**.
2. Replace `code` with a language code such as `fr` or `pt-BR`, and replace `name` with the language name to show in Settings.
3. Translate the text under `messages`. Keep the keys on the left.
   - Keep placeholders such as `{{name}}` and tags such as `<strong>…</strong>` exactly as they are. You can move them within the sentence.
   - Keys ending in `_one` and `_other` are plural forms. You can add the forms your language uses (`_zero`, `_two`, `_few`, `_many`).
4. Save the file as UTF-8 (up to 2 MB) and select **Add language pack**. If something is wrong, Han-ul lists what to fix.
5. Choose your display language in **Settings > General > Language** and restart Han-ul.

### Customizing English or Korean

Choose English or Korean, save the text file and keep its code (`en` or `ko`). Edit the messages you want to change. You can remove the rest or leave them empty to use the original wording. Add the pack and restart Han-ul. Delete the pack and restart to restore the original text.

Good to know

- For other languages, missing or empty text appears in the original English. This includes text added in newer versions of Han-ul. To translate it, save a new text file, update your file and add it again.
- Language packs do not apply to the installer or the Windows right-click menu.

## 한국어

언어팩(JSON 파일 하나)을 추가하면 한울을 다른 언어로 쓸 수 있습니다. 코드는 필요 없습니다.

1. **설정 > 일반 > 언어팩 만들기**에서 견본 언어로 영어 또는 한국어를 고르고 **견본 다운로드**를 누릅니다.
2. `code`에 `fr`, `pt-BR` 같은 언어 코드를, `name`에 설정에 보일 언어 이름을 적습니다.
3. `messages` 아래 문구를 번역합니다. 왼쪽 키는 그대로 둡니다.
   - `{{name}}` 같은 자리표시자와 `<strong>…</strong>` 같은 태그는 그대로 둡니다. 문장 안에서 위치는 옮겨도 됩니다.
   - `_one`, `_other`로 끝나는 키는 복수형입니다. 언어에 필요한 형태(`_one`, `_zero`, `_two`, `_few`, `_many`)를 더할 수 있습니다.
4. UTF-8로 저장하고(2MB까지) **언어팩 추가**를 누릅니다. 문제가 있으면 고칠 곳을 알려 줍니다.
5. **설정 > 일반 > 언어**에서 표시 언어를 고르고 한울을 다시 시작합니다.

### 기본 한국어·영어 문구 바꾸기

영어 또는 한국어를 골라 문구 파일을 저장하고 `code`는 `ko` 또는 `en` 그대로 둡니다. 바꿀 문구만 고치고 나머지는 지우거나 비워도 됩니다. 없거나 빈 문구는 같은 언어의 기본 문구로 표시됩니다. 팩을 추가하고 한울을 다시 시작합니다. 팩을 삭제하고 다시 시작하면 원래 문구로 돌아갑니다.

알아 두기

- 다른 언어에서 없거나 비어 있는 문구는 기본 영어로 보입니다. 한울 새 버전에서 추가된 문구도 마찬가지입니다. 번역하려면 문구 파일을 새로 저장해 파일에 더한 뒤 다시 추가합니다.
- 설치 화면과 Windows 우클릭 메뉴에는 적용되지 않습니다.
