# Stage 4 prerequisite observations

2026-11-23, Windows 11. Claude Code 2.1.328, Codex app-server 0.170.0.
Evidence: `stage4-check-results.json`, `stage4-check-last.log`. Only copied authentication and configuration were used; no login/logout or real settings writes.

## Permissions

- Claude project `.claude/settings.local.json` contained an exact `Bash(node -e …)` allow rule. The command returned `hanul_allowed`, with zero `control_request` notifications. A different command produced one `control_request` / `can_use_tool`; the probe denied it and it did not execute. Session: `d3381beb-0860-4e6c-9a62-d53e1393af18`.
- Codex `approvalPolicy: untrusted`, `sandbox: danger-full-access`: first thread `01a208c5-4278-7bb3-b043-fd9285f192c4` emitted `item/commandExecution/requestApproval`, with `proposedExecpolicyAmendment` and an `acceptWithExecpolicyAmendment` decision. The probe returned exactly the adapter's persistent-approval response. The copied home's `rules/default.rules` was created. New thread `01a208c5-81a5-75c3-bbb4-0e0ee863ba4a` executed the same PowerShell command with zero approval requests and exit code 0. Persistence was tested across threads in one app-server, not across an additional server restart.

## Native subagents

The copied real config has `[features].multi_agent = true`. Lead thread `01a208c5-b981-70f0-a06d-e5c47f1cd3e8` created child `01a208c5-d4a2-72c0-9a9f-c7d18ccff835` at `/root/check`; the child replied `ok`.

| Method | Item type | Observed identifiers and meaning |
|---|---|---|
| `item/started`, `item/completed` | `subAgentActivity` | `kind: started`, item `call_f293475002654d548ea0994e9fdadaf0`, `agentThreadId` = child, `agentPath` = `/root/check` |
| `item/started`, `item/completed` | `collabAgentToolCall` | `tool: wait`, item `call_facbdd407771409ca16df627601aa8ab`, parent `senderThreadId`; receiver list and agent states were empty |
| `item/agentMessage/delta` | Child text, no item object | Child `threadId`, child `turnId`, `itemId`, `delta: ok`; also receives child's `item/started`, `item/completed`, `turn/started`, `turn/completed` |
| `item/started`, `item/completed` | `subAgentActivity` | `kind: completed`, item `subagent-completed-01a208c5-d69f-7361-800e-f7f0ba7ec3f9`, same child thread and path |
| `item/started`, `item/completed` | `subAgentActivity` | `kind: interrupted`, item `call_72cf86fd5a1847e5b52bbf0fa7dc25f5`, emitted after the requested cleanup; the lead reported no separate close operation |

The item `completed` notification describes completion of the notification item: `kind: started` remains `started` there. Use `kind` and `agentThreadId` to track the subagent lifecycle, not merely the outer method or agent name. Child thread turns must not complete the parent's event queue. Their permission requests still need the host permission handler.

`-c features.multi_agent=false` did **not** disable native subagents with the selected model. CLI warning says that flag controls only the old fallback. A second check used `-c agents.enabled=false`: thread `01a208c6-b357-7103-b5e7-b7e1d1dcf3d8` replied `Subagent tools are unavailable.`, with no subagent or collaboration items. The warning states that explicit `features.multi_agent_v2=true` can override this setting; that combination was not tested. Production adapters do not disable either version.

The copied config's corporate MCP servers failed their startup handshakes; none were called by these probes. The first cleanup attempt met a Windows SQLite file lock; evidence had already been saved.

Integration constraint: native allow rules can execute without a host callback, as the Claude check demonstrates. Han-ul reserves declared files against concurrent workers and rejects received file-write approvals outside the list. This does not impose a filesystem sandbox on shell commands or preapproved native operations. Keeping the user's original permission settings means those operations cannot all be intercepted by the permission popup.
