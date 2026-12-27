# <img src="app/build/icon.png" width="36" alt=""> 한울 (Han-ul)

**Claude Code와 Codex가 한 팀으로 일하는 Windows 앱**

[내려받기](https://github.com/samkbw/han-ul/releases/latest) · [English](README.md)

한울은 공식 Claude Code와 Codex를 한 Windows 앱에서 쓸 수 있게 합니다. 사용자가 설치하고 로그인한 도구를 수정 없이 실행합니다. 리드 AI가 다른 AI 팀원에게 일을 나눠 맡길 수 있습니다.

앱 화면은 한국어와 영어를 지원합니다. [언어팩](TRANSLATING.md)으로 다른 언어를 추가하거나, 기본 한국어·영어 문구를 원하는 대로 바꿀 수 있습니다.

![프로젝트 파일, 편집기, AI 대화를 한 화면에 띄운 한울](.github/images/main.png)

## 왜 한울인가요?

한울은 Claude와 Codex에 '코드 작성'이나 '검토' 같은 역할을 미리 정해 두지 않습니다. 어느 쪽이든 리드가 될 수 있고, 어느 쪽이든 코드를 쓰고 검토할 수 있습니다.

대화와 결정은 한 리드가 이어서 맡고, 나눌 수 있는 일은 남은 사용량을 보고 팀원에게 맡깁니다. 필요하면 대화 중에 리드를 바꿀 수 있고, 새 리드는 이전 대화 기록을 찾아볼 수 있습니다. 그래서 AI를 직접 옮겨 다니며 상황을 처음부터 다시 설명하지 않아도 작업 흐름이 이어집니다.

## 주요 기능

- **AI 팀**: 대화하는 AI(리드)가 다른 AI에게 일을 나눠 맡기고, 진행 상황과 결과를 대화에서 보여 줍니다. 리드는 대화 중에도 Claude와 Codex 사이에서 바꿀 수 있습니다.
- **한 화면 작업**: 파일 탐색기, 편집기, 터미널, 브라우저, Git 변경 내용을 AI 대화 옆에서 봅니다.
- **대기 메시지**: AI가 답하는 동안 다음 메시지를 보내 두고, 고치거나 취소하거나 바로 보낼 수 있습니다.
- **여러 계정**: Claude와 Codex 계정을 여러 개 등록하고 사용량을 확인합니다.
  - 일은 기본으로 팀원 계정에 맡깁니다. 리드 계정은 팀원보다 사용량이 팀원 규칙의 '리드가 직접 맡는 기준'(기본 10%p) 이상 더 남았을 때만 씁니다. 큰 작업이 많으면 10 정도, 작은 작업이 많으면 30 정도로 맞춰 보세요. 그래야 한 계정에만 일이 몰리거나 너무 자주 바뀌지 않고, 팀원과 리드 계정이 적당히 돌아가면서 일합니다.
  - API 키처럼 5시간·주간 한도가 없는 계정은 '한도 없음'으로 표시하고, 사용량을 비교하지 않으며 기본으로 구독 계정 다음에 일을 맡깁니다. 팀원 규칙에서 먼저 쓰도록 바꿀 수 있습니다.
  - Enterprise 계정은 아직 실제 계정으로 확인하지 못했습니다. 지금은 5시간·주간 한도가 표시되면 구독 계정처럼, 비어 있으면 '한도 없음'으로 다룹니다.
- **일정**: 할 일과 일정을 달력으로 관리하고 알림을 받습니다. AI에게 말로 등록해 달라고 할 수도 있습니다.
- **한울 미니**: 작은 메신저 창에서 대화와 일정을 확인합니다.

![달력과 예정 일정을 왼쪽에 연 한울](.github/images/schedule.png)

## 설치 · 업데이트 · 제거

1. Windows x64에서 다음 도구 중 하나 이상을 설치하고 로그인하세요. [Claude Code](https://code.claude.com/docs/en/setup) · [Codex](https://developers.openai.com/codex/cli)
2. [릴리스](https://github.com/samkbw/han-ul/releases)에서 `han-ul-setup-<버전>.exe`를 내려받아 실행하세요. 아직 서명되지 않아 Windows SmartScreen 경고가 뜰 수 있습니다.
3. 한울을 실행하세요. 설치 파일에는 Claude Agent SDK가 들어 있지 않습니다. SDK가 필요하면 한울이 동의를 받은 뒤 공식 npm 등록소에서 내려받습니다.

기본 설정에서는 시작 30초 후와 이후 한 시간마다 업데이트를 확인하고 자동으로 내려받습니다. 도움말 메뉴에서도 확인할 수 있습니다. 시험판을 받으려면 설정에서 **시험판 업데이트 사용**을 켜세요.

제거하려면 Windows 설정 → 앱 → 설치된 앱 → Han-ul → 제거를 선택하세요.

## 소스에서 빌드

Windows x64에 Node.js 24.22.3을 설치하고 저장소 루트에서 다음 명령을 실행하세요.

```sh
cd app
npm ci
npm run typecheck
npm run build
npm start
```

`app/`에서 `npm run dist`를 실행하면 `app/dist/`에 설치 파일이 만들어집니다.

## 약관과 라이선스

사용하는 Claude Code와 Codex의 약관을 따라야 합니다. 정책이 바뀌면 구독으로 한울에서 해당 도구를 쓰지 못할 수 있습니다. [Anthropic 약관](https://www.anthropic.com/legal/consumer-terms) · [OpenAI 약관](https://openai.com/policies/terms-of-use/)

한울은 Anthropic 및 OpenAI와 무관합니다. 상표는 각 소유자에게 속합니다.

[MIT 라이선스](LICENSE) · Copyright © 2026 samkbw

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
| 사용자가 여는 사이트 | 내장 브라우저가 페이지와 리소스를 불러옵니다. 연결된 도구가 여는 로그인·권한 승인 페이지도 포함됩니다. 외부 링크는 기본 브라우저에서 엽니다. |

Git, 프로젝트 명령 등은 실행할 때 각자 설정된 서비스에 접속할 수 있습니다. Claude Code와 Codex가 직접 하는 통신은 각 회사의 정책을 따릅니다. [Anthropic 개인정보 처리방침](https://www.anthropic.com/legal/privacy) · [OpenAI 개인정보 처리방침](https://openai.com/policies/privacy-policy/)
