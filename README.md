# <img src="app/build/icon.png" width="36" alt=""> Han-ul (한울)

**Stop switching between Claude Code and Codex. Run them as one team.**

[Download](https://github.com/samkbw/han-ul/releases/latest) · [한국어](README.ko.md)

Han-ul is a Windows desktop app that puts Claude Code and Codex on one screen. Give a task to one AI, and it splits the work with the others.

It runs the Claude Code and Codex already installed on your PC, so you keep your existing accounts and settings.

![Han-ul showing project files, the editor and an AI chat side by side](.github/images/main.en.png)

## Why Han-ul?

If you use both Claude Code and Codex, this probably sounds familiar:

- You hit the limit on one, move to the other, and have to explain everything again.
- One is maxed out while the other has plenty of usage left.
- You keep several terminals open and copy results between them.

In Han-ul, one AI is the **lead**. It talks with you, checks how much usage is left, and hands work to the other AIs, its **teammates**. You can switch the lead partway through. The new lead can look up the earlier conversation, so you don't have to start over.

There are no fixed roles like "Claude codes, Codex reviews". Either one can lead, write code or review it.

## Make your own add-ons

**Describe what you need, and the AI makes it and keeps it as your own button.**

![Han-ul with add-on buttons on the left, a bouquet quote add-on open in the middle and the chat that made it on the right](.github/images/addons.en.png)

- **Create**: Just ask, for example "Make an add-on that works out bouquet prices". It can be a small app, a script, a saved prompt or a shortcut.
- **Keep a good answer**: Click the petal button under an answer to turn it into an add-on.
- **Style**: Change the shape, border, color and size, or show only the icon.
- **Share**: Export add-ons as files and share them with each other. Only open add-ons from people you trust. A marketplace is only under consideration, as security and other questions need to be worked out first.

Storing passwords in add-ons is not recommended, as they can leak. If you still need to, always encrypt them before saving.

## Han-ul Mini, when you want it small

Chat with your AI and keep up with your schedule in a small messenger-style window.

![Han-ul Mini with the chat list on the left and a reminder's chat, ready to start a task, on the right](.github/images/mini.en.png)

- **Just ask**: Start a chat without opening a project.
- **Reminders**: Click a reminder to open its chat and start the work with your AI right there.
- **All in one place**: Switch between chats, your schedule and add-ons with tabs.
- **Tidy up**: Mark finished chats as done to move them out of the way.

## Features

- **AI team**: The lead hands out work and shows progress and results in the chat. The **AI task** tab shows the files, pages and add-ons the AI is working with.
- **Everything on one screen**: Keep files, the editor, a terminal, a browser and Git changes next to the chat.
- **Built-in browser**: Search Google right from the address bar, and click the star to bookmark the sites you use often.
- **Queued messages**: Send your next message while the AI is still answering. You can edit or cancel it afterwards.
- **Account management**: Connect your own Claude and Codex accounts and see how much usage each has left.
- **Schedule**: Say "add a meeting tomorrow at 3" and it goes on the calendar, with a reminder. If you turn on suggestions, the AI also suggests what to do when you open the reminder's chat in Han-ul Mini.
- **Add-ons**: Describe what you need, and the AI [turns it into your own button](#make-your-own-add-ons).
- **Han-ul Mini**: Keep your chats and schedule in a [small messenger-style window](#han-ul-mini-when-you-want-it-small). You can choose which AI leads there.
- **Languages**: English and Korean are built in. Use [language packs](TRANSLATING.md) to add more or to change the built-in text.

![Han-ul with the calendar and upcoming events open on the left](.github/images/schedule.en.png)

## Which account gets the work?

- **Teammate accounts come first.** The lead's account is used only when it has at least 20 percentage points more usage left than the teammate with the most left, or when no teammate is available.
- **You can change that number in Teammate rules.** Try about 10 if you mostly run large tasks and about 30 if you mostly run small ones. A lower number means the lead takes on more work itself; a higher number sends more to teammates.
- **Accounts without limits come after subscription accounts.** These are accounts with no 5-hour or weekly limit, such as API keys, and they are shown as "Unlimited". You can put them first in Teammate rules.
- **Enterprise accounts haven't been tested yet.** For now, they are treated as subscription accounts if they report 5-hour or weekly limits, and as "Unlimited" if they don't.

## Install

Han-ul runs on Windows x64.

1. Install [Claude Code](https://code.claude.com/docs/en/setup) or [Codex](https://developers.openai.com/codex/cli) and sign in. You only need one of them.
2. Download `han-ul-setup-<version>.exe` from [Releases](https://github.com/samkbw/han-ul/releases) and run it. It isn't code-signed yet, so Windows SmartScreen may show a warning.
3. Open Han-ul. The Claude Agent SDK is not included in the installer. If it's needed, Han-ul asks first and then downloads it from the official npm registry.

**Updates** are checked 30 seconds after startup and then every hour, and downloaded automatically. You can also check from the Help menu. To get prereleases, turn on **Get prerelease updates** in Settings.

**To uninstall**, go to Windows Settings → Apps → Installed apps → Han-ul.

## Build from source

You need Windows x64 and Node.js 24.22.3. Run these from the repository root:

```sh
cd app
npm ci
npm run typecheck
npm run build
npm start
```

To create the installer in `app/dist/`, run `npm run dist` in `app/`.

## License

[MIT License](LICENSE) · Copyright © 2026 samkbw

Your use of Claude Code and Codex is covered by each company's terms. If those terms or policies change, you may no longer be able to use a subscription account in Han-ul. [Anthropic terms](https://www.anthropic.com/legal/consumer-terms) · [OpenAI terms](https://openai.com/policies/terms-of-use/)

Han-ul is a personal project and is not affiliated with Anthropic or OpenAI. Trademarks belong to their respective owners.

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
| `www.google.com` | Search for what you typed when you press Enter in the built-in browser's address bar and it isn't a web address. |
| Sites you open | The built-in browser loads pages and their resources. Bookmarking a page also downloads and saves the site's icon. This includes sign-in and authorization pages opened by connected tools. External links open in your default browser. |

Git, project commands and other tools can contact their configured services when you run them. Claude Code and Codex handle their own network traffic under their providers’ policies. [Anthropic privacy policy](https://www.anthropic.com/legal/privacy) · [OpenAI privacy policy](https://openai.com/policies/privacy-policy/)
