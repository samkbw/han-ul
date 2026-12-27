# <img src="app/build/icon.png" width="36" alt=""> Han-ul (한울)

**A Windows app where Claude Code and Codex work as a team**

[Download](https://github.com/samkbw/han-ul/releases/latest) · [한국어](README.ko.md)

Han-ul brings the official Claude Code and Codex tools into one Windows app. It runs the tools you install and sign in to as they are. A lead AI can split a task among other AI teammates.

The interface is available in English and Korean. You can use [language packs](TRANSLATING.md) to add other languages or customize the default English and Korean text.

![Han-ul showing project files, the editor and an AI conversation side by side](.github/images/main.png)

## Why Han-ul?

Han-ul does not give Claude and Codex fixed roles such as "writes the code" or "reviews it". Either one can be the lead, and either one can write and review code.

One lead keeps the conversation and the decisions, and hands work that can be split to teammates based on their remaining usage. When you need to, you can switch the lead mid-conversation, and the new lead can look up the earlier conversation. Your work keeps its flow without you moving between AIs and explaining everything from the start.

## Features

- **AI team**: The AI you talk to (the lead) hands parts of a task to other AIs and shows their progress and results in the conversation. You can switch the lead between Claude and Codex mid-conversation.
- **One workspace**: Browse files, edit code, use a terminal and browser, and review Git changes next to the conversation.
- **Queued messages**: Send the next message while the AI is still answering, then edit it, cancel it or send it right away.
- **Multiple accounts**: Add several Claude and Codex accounts and check their usage.
  - Work normally goes to teammate accounts. The lead's account is used only when it has more usage left than the teammates by at least the "Lead margin" in the team rules (default 10 percentage points). Try about 10 if you mostly run large tasks and about 30 if you mostly run small ones. That way the teammate and lead accounts take turns at a sensible pace, without work piling up on one account or switching too often.
  - Accounts without 5-hour or weekly limits, such as API keys, are shown as unlimited. Their usage is not compared, and by default they get work after subscription accounts. You can change this order in the team rules.
  - Enterprise accounts have not been verified with a real account yet. For now, they are treated like subscription accounts if 5-hour or weekly limits are reported, and as unlimited if those limits are empty.
- **Schedule**: Manage tasks and events on a calendar with reminders, or ask the AI to add them for you.
- **Han-ul Mini**: Check conversations and your schedule in a small messenger-style window.

![Han-ul with the calendar and upcoming events open on the left](.github/images/schedule.png)

## Install, update and uninstall

1. On Windows x64, install and sign in to at least one tool. [Claude Code](https://code.claude.com/docs/en/setup) · [Codex](https://developers.openai.com/codex/cli)
2. Download and run `han-ul-setup-<version>.exe` from [Releases](https://github.com/samkbw/han-ul/releases). The installer is unsigned, so Windows SmartScreen may show a warning.
3. Open Han-ul. The installer excludes the Claude Agent SDK. If Han-ul needs it, it asks for permission before downloading it from the official npm registry.

By default, Han-ul checks for updates 30 seconds after startup and then hourly. It downloads updates automatically. You can also check from the Help menu. To receive prereleases, enable **시험판 업데이트 사용** in Settings.

To uninstall, open Windows Settings → Apps → Installed apps → Han-ul → Uninstall.

## Build from source

On Windows x64 with Node.js 24.22.3, run these commands from the repository root.

```sh
cd app
npm ci
npm run typecheck
npm run build
npm start
```

Run `npm run dist` in `app/` to create the installer in `app/dist/`.

## Terms and license

Follow the terms for each tool you use. Policy changes may prevent you from using a subscription with Han-ul. [Anthropic terms](https://www.anthropic.com/legal/consumer-terms) · [OpenAI terms](https://openai.com/policies/terms-of-use/)

Han-ul is independent of Anthropic and OpenAI. Trademarks belong to their respective owners.

[MIT License](app/LICENSE) · Copyright © 2026 samkbw

## Code signing policy

We plan to apply to SignPath Foundation. Han-ul is currently unsigned. After approval, we will use the following credit for signed releases. [SignPath terms](https://signpath.org/terms.html)

> Free code signing provided by SignPath.io, certificate by SignPath Foundation

- Committers and reviewers — samkbw
- Approvers — samkbw
- [Privacy](#privacy)

## Privacy

Han-ul keeps settings and diagnostic logs on your PC. It does not collect or send usage statistics. These are its network requests.

| Destination | When and why |
| --- | --- |
| `github.com` and GitHub release asset hosts | Check the release feed and download update files when updates are enabled. |
| `api.github.com` | Check the latest stable release and fetch missing release notes by version after an update. |
| `registry.npmjs.org` | Download the Claude Agent SDK after you agree. Check the latest Codex version when you request a Codex update. |
| `date.nager.at` | When the calendar needs public holidays, send the country code from your system locale and the year. Cache the result for 24 hours. |
| `127.0.0.1` | Connect local tools to Han-ul and exchange session events on your PC. |
| Sites you open | The built-in browser loads pages and their resources. This includes sign-in and authorization pages opened by connected tools. External links open in your default browser. |

Git, project commands and other tools can contact their configured services when you run them. Claude Code and Codex handle their own network traffic under their providers’ policies. [Anthropic privacy policy](https://www.anthropic.com/legal/privacy) · [OpenAI privacy policy](https://openai.com/policies/privacy-policy/)
