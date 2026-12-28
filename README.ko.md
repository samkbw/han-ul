# <img src="app/build/icon.png" width="36" alt=""> 한울 (Han-ul)

**Claude Code랑 Codex, 번갈아 켜지 말고 한 팀으로 쓰세요.**

[다운로드](https://github.com/samkbw/han-ul/releases/latest) · [English](README.md)

한울은 Claude Code와 Codex를 한 화면에서 같이 쓰는 Windows용 데스크톱 앱입니다. AI 하나에게 일을 시키면 알아서 다른 AI들과 나눠서 합니다.

PC에 설치된 Claude Code와 Codex를 그대로 실행하기 때문에, 쓰던 계정과 설정도 그대로 쓰면 됩니다.

![프로젝트 파일, 에디터, AI 채팅을 한 화면에 띄운 한울](.github/images/main.png)

## 왜 만들었나요?

Claude Code랑 Codex, 둘 다 쓰는 분들 많으시죠? 그러다 보면 이런 일이 생깁니다.

- 한쪽 사용량이 다 차서 다른 쪽으로 옮기면, 하던 일을 처음부터 다시 설명해야 합니다.
- 한쪽은 한도에 걸렸는데 다른 쪽은 사용량이 남아돕니다.
- 터미널을 여러 개 띄워 놓고 결과를 복사해서 옮깁니다.

한울에서는 AI 하나가 **리드**를 맡습니다. 나와 대화하면서, 남은 사용량을 보고 다른 AI(**팀원**)에게 일을 맡깁니다. 중간에 리드를 바꿔도 새 리드가 이전 대화를 찾아볼 수 있어서 다시 설명할 필요가 없습니다.

Claude는 코딩, Codex는 리뷰처럼 역할을 정해 두지도 않습니다. 둘 다 리드가 될 수 있고, 둘 다 코딩도 리뷰도 합니다.

## 주요 기능

- **AI 팀**: 리드가 팀원에게 일을 나눠 주고, 진행 상황과 결과를 채팅창에 보여 줍니다.
- **한 화면에서 개발**: 채팅 옆에 파일, 에디터, 터미널, 브라우저, Git 변경 사항을 띄워 놓고 작업합니다.
- **내장 브라우저**: 주소창에서 바로 Google 검색을 하고, 자주 가는 사이트는 별을 눌러 즐겨찾기에 추가합니다.
- **메시지 미리 보내기**: AI가 답하는 중에도 다음 할 말을 미리 보내 둡니다. 보낸 뒤에 고치거나 취소해도 됩니다.
- **계정 관리**: 본인의 Claude와 Codex 계정을 연결하고, 계정별 남은 사용량을 봅니다.
- **일정 관리**: "내일 3시 회의 잡아 줘"라고 하면 달력에 넣고 알림도 줍니다.
- **애드온**: 필요한 걸 말하면 AI가 만들어 주고, 그게 내 버튼으로 남습니다. 작은 앱, 스크립트, 자주 쓰는 요청, 바로가기를 만들 수 있고 카드 모양도 마음대로 꾸밉니다. 애드온을 파일로 내보내 서로 주고받을 수 있습니다. 믿을 수 있는 사람이 만든 것만 여세요. 마켓플레이스는 보안 등 살펴볼 것이 많아 아직 검토 중입니다. 애드온에 비밀번호를 저장하는 방식은 유출 위험이 있어 권장하지 않습니다. 그래도 저장하려면 반드시 암호화한 뒤 저장하세요.
- **한울 미니**: 메신저처럼 작은 창으로 띄워 두고 씁니다.
- **언어**: 한국어와 영어를 지원하고, 다른 언어는 [언어팩](TRANSLATING.md)으로 추가합니다. 기본 한국어·영어 문구도 언어팩으로 바꿀 수 있습니다.

![달력과 예정 일정을 왼쪽에 연 한울](.github/images/schedule.png)

## 일은 어느 계정에 맡기나요?

- **팀원 계정이 먼저입니다.** 리드 계정은 팀원보다 사용량이 20%p 이상 더 남았을 때만 씁니다.
- **기준은 팀원 규칙에서 바꿉니다.** '리드가 직접 맡는 기준'을 큰 작업이 많으면 10, 작은 작업이 많으면 30 정도로 맞춰 보세요. 숫자가 작을수록 리드가 직접 맡는 일이 늘고, 클수록 팀원에게 더 맡깁니다.
- **한도가 없는 계정은 구독 계정 다음입니다.** API 키처럼 5시간·주간 한도가 없는 계정을 말하고, 화면에는 '한도 없음'으로 나옵니다. 먼저 쓰고 싶으면 팀원 규칙에서 바꾸면 됩니다.
- **Enterprise 계정은 아직 테스트해 보지 못했습니다.** 지금은 5시간·주간 한도가 나오면 구독 계정으로, 안 나오면 '한도 없음'으로 봅니다.

## 설치

Windows x64에서 쓸 수 있습니다.

1. [Claude Code](https://code.claude.com/docs/en/setup)나 [Codex](https://developers.openai.com/codex/cli)를 설치하고 로그인합니다. 하나만 있어도 됩니다.
2. [릴리스](https://github.com/samkbw/han-ul/releases)에서 `han-ul-setup-<버전>.exe`를 받아 실행합니다. 아직 코드 서명이 없어서 Windows SmartScreen 경고가 뜰 수 있습니다.
3. 한울을 켭니다. Claude Agent SDK는 설치 파일에 들어 있지 않습니다. 필요하면 한울이 먼저 물어보고 공식 npm에서 받습니다.

**업데이트**는 한울을 켜고 30초 뒤, 그다음부터 한 시간마다 확인해서 자동으로 받습니다. 도움말 메뉴에서 직접 확인해도 됩니다. 시험판도 받고 싶으면 설정에서 **시험판 업데이트 사용**을 켜세요.

**제거**는 Windows 설정 → 앱 → 설치된 앱 → Han-ul에서 합니다.

## 직접 빌드하기

Windows x64와 Node.js 24.22.3이 필요합니다. 저장소 루트에서 실행하세요.

```sh
cd app
npm ci
npm run typecheck
npm run build
npm start
```

설치 파일은 `app/`에서 `npm run dist`를 실행하면 `app/dist/`에 만들어집니다.

## 라이선스

[MIT 라이선스](LICENSE) · Copyright © 2026 samkbw

Claude Code와 Codex를 쓸 때는 각 회사의 약관을 따라야 합니다. 약관이나 정책이 바뀌면 한울에서 구독 계정을 못 쓰게 될 수도 있습니다. [Anthropic 약관](https://www.anthropic.com/legal/consumer-terms) · [OpenAI 약관](https://openai.com/policies/terms-of-use/)

한울은 Anthropic이나 OpenAI와 관련이 없는 개인 프로젝트입니다. 상표는 각 소유자에게 있습니다.

## Code signing policy

SignPath Foundation에 신청할 예정입니다. 현재 한울은 서명되지 않았습니다. 승인 후 서명된 릴리스에 아래 문구를 표시할 예정입니다. [SignPath 조건](https://signpath.org/terms.html)

> Free code signing provided by SignPath.io, certificate by SignPath Foundation

- Committers and reviewers(커밋 및 검토) — samkbw
- Approvers(승인) — samkbw
- [개인정보 안내](#privacy)

## Privacy

한울은 설정과 진단 로그를 PC에 저장합니다. 사용 통계는 수집하거나 보내지 않습니다. 한울의 통신 내역은 다음과 같습니다.

| 접속 대상 | 시점과 용도 |
| --- | --- |
| `github.com`, GitHub 릴리스 파일 서버 | 업데이트가 켜져 있을 때 릴리스 목록을 확인하고 업데이트 파일을 받습니다. |
| `api.github.com` | 최신 정식 버전을 확인합니다. 업데이트 후 변경 내용이 없으면 버전별 릴리스 노트를 조회합니다. |
| `registry.npmjs.org` | 동의 후 Claude Agent SDK를 받습니다. Codex 업데이트를 요청하면 최신 버전을 확인합니다. |
| `date.nager.at` | 달력에 공휴일 정보가 필요할 때 시스템 지역 설정의 국가 코드와 연도를 보냅니다. 결과는 24시간 저장합니다. |
| `127.0.0.1` | 같은 PC에서 도구를 한울에 연결하고 세션 이벤트를 주고받습니다. |
| `www.google.com` | 내장 브라우저 주소창에 웹 주소가 아닌 말을 입력하고 Enter를 누르면 그 말을 검색합니다. |
| 사용자가 여는 사이트 | 내장 브라우저가 페이지와 리소스를 불러옵니다. 즐겨찾기에 추가하면 사이트 아이콘도 받아 저장합니다. 연결된 도구가 여는 로그인·권한 승인 페이지도 포함됩니다. 외부 링크는 기본 브라우저에서 엽니다. |

Git, 프로젝트 명령 등은 실행할 때 각자 설정된 서비스에 접속할 수 있습니다. Claude Code와 Codex가 직접 하는 통신은 각 회사의 정책을 따릅니다. [Anthropic 개인정보 처리방침](https://www.anthropic.com/legal/privacy) · [OpenAI 개인정보 처리방침](https://openai.com/policies/privacy-policy/)
