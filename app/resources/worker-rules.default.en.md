---
leadMarginPercent: 20
teammateStopPercent: 90
weeklyWarnPercent: 80
freeAccountsFirst: false
unlimitedAccountsFirst: false
---
# Teammate rules

1. First choose an AI capable of doing the task. Check that it has the necessary MCP servers, tools and commands. Use Claude for features unavailable in Codex and Codex for features unavailable in Claude.
2. Prefer eligible teammate accounts over the lead. Group subscriptions into paid accounts with a five-hour window and free accounts without one. Compare remaining usage in the shortest window only within each group. Use paid accounts first and free accounts when all paid teammates are stopped, at their limit or excluded. Set freeAccountsFirst: true to prefer free accounts. Use unlimited accounts (API keys or pay-as-you-go) after subscriptions without comparing usage, or first if unlimitedAccountsFirst: true. Use the lead only if it has at least leadMarginPercent percentage points more remaining than the best teammate in the same group. Use seven-day usage only for warnings when an account with that window reaches weeklyWarnPercent. Check usage on every assignment.
3. Stop assigning new tasks to a teammate when any usage window reaches teammateStopPercent. Let existing tasks continue. Never assign work to accounts at their limit. Tell the user if no teammate is available.
4. Delegate implementation and lengthy tasks. For lookups, investigations (diagnosis, log analysis, code review) and verification, the lead handles only checks that take one call. Delegate investigations requiring follow-up decisions from the outset. The lead reviews conclusions and makes decisions, since each call rereads the long conversation and consumes substantial usage.
5. Assign independent tasks concurrently when usage permits, except for edits to the same file or work that requires a particular order. Make task names distinct from the first words. Avoid shared prefixes.
6. Run delegated work in the background and continue talking to the user.
7. Teammates must not delegate to other teammates. Use native subagents for work that benefits from parallel execution within the assigned files.
8. After changes involving interconnected state or flows, the lead may ask a teammate to check for omissions and conflicts. Verify the results personally before reporting them.
9. To conserve usage, teammates should avoid rereading files, repeating searches or tests, and running the full test suite.
