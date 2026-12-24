# Paseo 0.22.4 on Windows: go or no-go

Tested 2026-12-23 with Codex CLI 0.178.0 and Claude Code 2.1.357, on a separate daemon (port 6799, its own home) with throwaway repos.

| Check | Codex | Claude |
| --- | --- | --- |
| Stream, cancel, follow up with context | Pass | Pass |
| Ask a question, request approval, refuse, approve | Pass | Pass |
| Change model mid-chat (confirmed in the provider's own log) | Pass | Pass |
| Read only cannot write, also after a model change | Pass | Not tested |
| Workspace cannot write outside its checkout or to `.git` | Pass | Not applicable |
| Three agents at once (1 Codex, 2 Claude), approvals answered in reverse | Pass, 4 of 5 runs | Pass, 5 of 5 runs |
| Median time to first follow-up text, against acpx | 2.2 s against 4.2 s | 0.5 s against 2.1 s |
| Resume after a daemon restart | Pass | Pass |
| Approval waits while no client is connected | Pass | Pass |
| Sleep | **Pending** | **Pending** |
| A night of use | **Pending** | **Pending** |

In the fifth parallel run Codex mistyped the path and wrote inside its own checkout, so it had nothing to ask. No events were crossed.

## Run it again

```powershell
node scripts/paseo-gate.mjs <probe> --provider codex --sdk <folder with @getpaseo/client> --work <scratch folder>
```

Probes: `chat`, `cancel`, `approve`, `question`, `sandbox`, `parallel`, `disconnect`, `latency`, `restart` (needs `--home`, run it alone) and `soak`. It refuses the default daemon on port 6767.

## What the adapter must handle

- **Cancel and set model** are missing from the public handle. `cancelAgent` and `setAgentModel` are on `@getpaseo/client/internal/daemon-client`. Pass that client to `createPaseoApi` to use both over one connection. Pin the exact version.
- **Read only for Codex** is not a selectable mode. Use mode `auto` with `options: { sandbox_mode: "read-only" }`.
- **Codex answers are matched by question `header`**, Claude's by question text. If no Codex answer matches, Paseo silently sends the first option. Never send an answer that does not match.
- **A daemon restart drops waiting approvals** and closes the agent. Nothing is written, but the chat must show that the request is gone.
- **Agent-launching tools** are off with `daemon.tools.enabled false`. No test agent saw them.
- **Labels** can be set on create and used to filter `agents.list`, so they can hold the chat ID.
- **`switchAgentProvider`** exists and builds its own handoff. Compare it with step 5 before writing one.

## In ce-ade

Settings > AI Agent > Runtime selects Paseo for new Codex and Claude chats. The setting is `agents.chatRuntime`. The old integration used `agents.runtime`, which stays ignored. Code: `src-tauri/src/agents/paseo.rs` and `paseo/bridge.mjs`.

Tested 2026-12-23 through the app with real Codex and Claude chats: install, all four access modes, approve and refuse, questions, cancel, close and reopen, app restart, and six chats at once.

- **Codex 0.178 rejects `approval_policy: "untrusted"`**, although Paseo still accepts it. Use `on-request`.
- **Always-ask rules reach Codex only when a command needs more than its sandbox.** Full Access keeps the workspace sandbox while any rule is on, and drops it when there are none.
- **Codex's Windows sandbox runs as another user**, so plain `git` reports "dubious ownership". Codex worked around it by passing `safe.directory` itself.
- **Codex asks before it calls an MCP tool.** Only ce-ade's `ask_question` is approved outside Full Access.
- **An open agent keeps its tool servers running**, so the bridge closes one after 15 unused minutes. The next message reopens the conversation.

The soak's two scratch repos were deleted by mistake at 16:06 on 2026-12-23 and recreated about a minute later. Its daemon and agents kept running.
