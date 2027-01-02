# ce-ade architecture

ce-ade is a Tauri 2 desktop app. A React UI runs in a webview, and a Rust window process does file, git, process and credential work. Coding agents run in a second process of the same executable: ce-ade's agent daemon. That daemon starts each provider CLI and streams the session back to the window.

```mermaid
flowchart TD
  UI["React UI"] -->|"invoke()"| Rust["Rust window process"]
  Rust -->|"events / channels"| UI

  Rust -->|"named pipe or socket"| Daemon["Agent daemon"]
  Daemon --> Drivers["Provider drivers"]
  Drivers --> CLIs["Codex, Claude, Copilot, OpenCode, Pi, Antigravity, Grok Build, custom ACP agents"]
  CLIs -->|"tool calls"| MCP["MCP servers"]
  MCP -->|"loopback"| Daemon

  Rust --> GW["Vercel AI Gateway: AI Chat, completions"]
  Rust --> OS["git, files, terminals, tasks, language servers"]
  Daemon <-->|"encrypted WebSocket"| Relay["Relay"]
  Relay <--> Phone["Pilot: Companion on a phone"]
  Relay <--> Other["Pilot or Host: another desktop daemon"]
```

## 1. Terms

| Term | Meaning | Examples |
| --- | --- | --- |
| **Provider** (agent) | The CLI that talks to a model and edits code. It has its own login. | Codex, Claude |
| **Runtime** | The layer ce-ade uses to start a provider and stream its session. | ce-ade daemon |
| **Driver** | Daemon code that speaks one provider protocol and turns it into chat events. | Codex `app-server`, Claude stream-json, ACP |
| **Work mode** | How ce-ade instructs or orchestrates a turn. | Agent, Plan, Swarm |
| **Permission mode** | What a turn may do without asking. | Read only, read and edit, full access |
| **Host** | The computer that shares its projects and runs coding agents, tasks and terminals. | A desktop at home, a server |
| **Pilot** | The device you use to work on a Host’s projects. | Companion on a phone, ce-ade on a laptop |

## 2. Frontend (`desktop/frontend/`)

React 19, TypeScript, Vite 8, Tailwind 4, Zustand (state), Monaco (editor), xterm (terminal).

| Part | Location | Does |
| --- | --- | --- |
| Entry | `src/main.tsx` | Picks what to load from the window label and launch arguments |
| Main window | `pages/Workbench.page.tsx` | Editor, panels, Agent Chat and Chat Mode |
| Agent Chat | `components/Agent/` | Composer, transcript, approvals, questions, plans, Swarm and Cheap cards |
| Chat Mode | `components/ChatMode/` | General AI chat with its own projects and files |
| Panels | `components/Panels/` | Explorer, search, source control, pull requests, tasks, terminal, usage and others |
| State | `lib/stores/` | One Zustand store per area. `agents.ts` is the core of Agent Chat. |
| Backend calls | `lib/git-client.ts`, `agent-client.ts`, `chat-client.ts`, `workbench-client.ts` | Typed wrappers around `invoke` |

Settings and detached browser tabs open in their own windows. Each window has a separate JavaScript runtime, so windows do not share stores.

## 3. Frontend ↔ backend

- **Request:** component → store → client wrapper → `invoke("command")` → Rust command → result.
- **Push:** Rust emits events such as `agent-event`, `agent-permission-request`, `fs-changed` and `index-ready`. Turn events go only to the window that started the turn.
- **Commands** are registered in `desktop/src-tauri/src/lib.rs`. **Shared types** live in `desktop/types/`.
- A daemon turn can outlive the window. `agent_join` follows a running turn again from its first event.

## 4. Backend (`desktop/src-tauri/src/`)

| Area | Modules | Does |
| --- | --- | --- |
| Startup and windows | `lib.rs`, `windows.rs`, `cli.rs` | Plugins, commands, window ownership, launch arguments, shutdown, `--daemon` |
| Agents | `agents.rs`, `agents/` | Sessions, turns, runtimes, Cheap, Swarm |
| Agent daemon | `daemon/` | Process lifetime, named pipe or socket, one thread per turn |
| Remote access | `connect/`, `agents/sharing.rs`, `agents/sharing/` | Pairing, relay connection, access levels, and what a paired device can ask for |
| Provider drivers | `agents/drivers/` | Codex, Claude, Pi, and ACP for Copilot, OpenCode, Antigravity and Grok Build |
| Agent rules and access | `agent_rules.rs`, `agent_ignore.rs`, `agent_permissions.rs`, `agents/access.rs`, `agents/host.rs` | Project rules, hidden files, remembered approvals |
| AI Chat | `ai_chat.rs`, `chat_mode.rs` | Gateway requests, attachments, chat history |
| Git | `git/` | Runs the `git` CLI: status, diff, branches, stash, worktrees, pull requests |
| Files | `files.rs`, `fs_edit.rs`, `watcher.rs` | Read, write, move, watch for changes |
| Search | `index.rs`, `code_graph/` | File and text search. SQLite graph of symbols and references. |
| Tasks and terminals | `tasks.rs`, `terminal.rs`, `validation.rs` | Project tasks, PTY shells, automated checks |
| Language servers | `lsp.rs`, `lsp_client.rs` | Start servers and relay LSP messages to Monaco |
| Browser and desktop | `browser*.rs`, `computer*.rs` | Embedded browser tabs, desktop control |
| Extensions | `plugins/`, `skills.rs`, `mcp_discover.rs`, `codemode/` | Plugins, skills, MCP discovery, sandboxed scripts for agents |
| Settings | `app_settings.rs`, `app_storage.rs`, `project_ade.rs` | App settings, migrations, the project's `.ce-ade/` folder |
| Usage | `usage.rs`, `provider_usage.rs`, `agent_models.rs` | Process resource use, provider limits, model prices from models.dev |

## 5. Agent runtimes

The daemon implements `AgentBackend` (`agents/backend.rs`): `start`, `send`, `cancel`, `set_model`. It produces ACP-style events for the chat UI.

| | **ce-ade daemon** |
| --- | --- |
| Code | `daemon/`, `agents/remote.rs`, `agents/host.rs`, `agents/drivers/` |
| What runs | One private daemon copied from the app executable. It starts the provider CLI itself. |
| Transport | JSON lines on a named pipe (Windows) or a Unix socket |
| Install | Ships with the app. The window copies the executable into `state/daemon/bin/`. |
| Agents | The seven built-in providers and custom ACP agents |
| Used for | New chats, Cheap, Swarm, commit messages and PR descriptions |
| Chat files | `state/chats/` (`state-dev/chats/` in a debug build). Record IDs start with `chat-`. |

- New chats start on the daemon. Settings no longer offer a runtime picker. An older runtime setting loads as the daemon.
- An older chat that still has messages is copied into `state/chats/` the next time it is opened. The first new turn includes that transcript as context.
- The daemon is the same program with `--daemon` and an absolute `--daemon-home`. `--daemon-launch` starts that process detached so closing the window cannot take it down.
- Windows talks to the daemon over a named pipe that only this user can open. Other systems use a socket in the daemon folder.
- **Keep agents running after closing ce-ade** is on by default. Off stops every agent with the window. After the last window leaves and the last turn ends, an idle daemon stops after 60 seconds, unless remote access is on. An unused provider process stays open for 15 minutes.
- A rebuilt app replaces an idle daemon from the previous build. A busy daemon from another build stays until it is idle or stopped from **Settings → Agents**.
- While the daemon is running it shows a tray icon titled **ce-ade daemon**. Right-click **Kill daemon** to stop the daemon and every agent in it, including after the window has crashed.
- The daemon handles all Codex chat turns. The model picker uses a short-lived `codex app-server` connection without opening a thread. Older desktop Codex transcripts remain readable and searchable through `agent_cache/legacy_codex.rs`.

### Drivers

| Provider | Driver | Launch |
| --- | --- | --- |
| Codex | `agents/drivers/codex.rs` | `codex app-server` |
| Claude | `agents/drivers/claude.rs` | `claude -p` with stream-json in and out |
| Pi | `agents/drivers/pi.rs`, `pi-gate.mjs` | Node runs `pi-gate.mjs`, which starts `pi --mode rpc` and makes Pi ask before tools |
| GitHub Copilot | `agents/drivers/acp.rs` | `copilot --acp` |
| OpenCode | `agents/drivers/acp.rs` | `opencode acp` |
| Antigravity | `agents/drivers/acp.rs`, `agents/drivers/antigravity.rs` | `agy acp --cli_dir_name ce-ade` |
| Grok Build | `agents/drivers/acp.rs`, `agents/drivers/grok.rs` | `grok agent --no-leader --plugin-dir … stdio` |
| Custom agents | `agents/drivers/acp.rs` | The command saved in **Settings → Agents** |

### Provider gate

Agent CLIs update on their own and can change what they do without asking. `pnpm gate:providers` (the **Provider Gate** task) runs `desktop/src-tauri/tests/providers.rs` with each real CLI in throwaway repos: read-only and Plan mode, editing, approvals, parallel chats, resume, stopping and tool-free replies. **Provider Gate (changed)** runs only the agents whose CLI version or driver code changed since their last pass.

| Result | Meaning |
| --- | --- |
| `LEAK` | The agent got past ce-ade's rules. Fix the driver before you ship. It is never tried again |
| `FAIL`, `TIMEOUT` | Something else broke, twice in a row |
| `BLOCKED` | The CLI could not answer: sign-in, limits or a retired model. Nothing was shown about the rules |

For a new provider, add it to `AGENTS` in `agents/host.rs` and give it small models in `models` in `tests/providers.rs`. The gate finds it from there. A CLI that acts without asking needs its own fix in its driver, and a check at every start that the fix is active. `grok.rs` and `antigravity.rs` show how.

Each driver turns provider messages into the ACP-style updates the chat already shows, and turns approval requests into the tool calls that access checks.

## 6. Providers

### Coding agents

These edit code and use tools. Each uses its own CLI and account.

| Provider | ID | Daemon |
| --- | --- | :---: |
| Codex | `codex` | ✓ |
| Claude | `claude` | ✓ |
| GitHub Copilot | `copilot` | ✓ |
| OpenCode | `opencode` | ✓ |
| Pi | `pi` | ✓ |
| Antigravity | `antigravity` | ✓ |
| Grok Build | `grok-build` | ✓ |
| Custom agents | User-defined | ✓ |

### Model gateway

AI Chat, Chat Mode, inline completion and generated worktree names use **Vercel AI Gateway**, not a coding agent. The UI builds requests with the AI SDK, and Rust sends them and streams the response back.

Rust also has key slots for OpenRouter, Cloudflare, Requesty and LiteLLM. Those providers are listed as coming soon, and requests currently go only to Vercel.

## 7. What happens in an agent turn

1. The composer collects the prompt, attachments, model, work mode and permission mode.
2. `stores/agents.ts` calls `agent_prompt`. Cheap calls `cheap_prompt` and Swarm calls `swarm_prompt`.
3. Rust checks that this window owns the chat, then waits if another editing turn is using the same checkout.
4. Rust sends the turn to the daemon. An older leftover chat is copied into a daemon chat first.
5. The window prepares the prompt with project rules, task guidance, ignore rules and security scope. Simple mode skips rules, task guidance and MCP servers.
6. For a daemon chat, the window sends a turn spec to the daemon. The daemon starts or resumes the provider through its driver, with the turn's MCP servers.
7. Text, reasoning and tool calls stream back as `agent-event`. The store batches them into the transcript.
8. Approval requests and questions pause the turn until they are answered. If the window is closed and keep-running is on, the daemon holds the request until a window returns.
9. The turn ends. The daemon writes the chat file, the window returns the result and the files changed.

Cheap and Swarm use the same daemon as the visible chat. The last visible reply comes from that chat.

Commit messages and pull request descriptions call `agents::ask`, which uses the daemon.

### Work modes

| Mode | Behavior | Daemon |
| --- | --- | :---: |
| Agent | Does the task with the selected permissions | ✓ |
| Plan | Read only. Produces an editable Markdown plan. | ✓ |
| Ask | Read only. Answers questions. | ✓ |
| Debug | Gathers evidence before making a fix | ✓ |
| Simple | Minimal prompt, without rules, skills or MCP servers | ✓ |
| Cheap | A cheaper model does routine work, then the selected model reviews and finishes | ✓ |
| Swarm | A planner splits the work, up to six specialists run in parallel, then the lead integrates and verifies. Can use drafts or git worktrees. | ✓ |

### Permissions

The daemon checks each tool call in `agents/host.rs`, using `agents/access.rs` for protection, remembered approvals and permission mode. The strictest result wins. A call that still needs a person pauses the turn.

1. A question tool is allowed.
2. An always-ask rule asks, or denies the call in Read Only.
3. Custom Policy can deny a call.
4. Protection, a remembered deny, or Read Only can deny a call.
5. A remembered allow in Full Access, or an allowed project file, can allow a call.
6. Full Access can allow a remaining call unless an always-ask rule still applies.
7. Anything else asks the user.

This covers only the calls a provider submits for approval.

## 8. Agent tools (MCP)

The window builds the server list for each session. Built-in servers are small stdio processes that call back over loopback. A daemon turn sets `CE_ADE_DAEMON_TOOLS` so those servers call the daemon, and a question can wait even if the window is closed.

| Server | Gives the agent | Available |
| --- | --- | --- |
| `tasks` | Run and read tasks from `.ce-ade/tasks.yml` | When the project has tasks |
| `ce-ade-browser` | Control embedded browser tabs | By default |
| `ce-ade-questions` | Ask the user a question | By default |
| `ce-ade-computer` | Control desktop windows, mouse and keyboard | If enabled |
| `ce-ade-codemode` | Run short sandboxed JavaScript over project, git and code graph reads. Full mode also allows changes. | If enabled |
| User, project and plugin servers | Anything else | From Settings, `.ce-ade/mcp.json` and plugins |

The separate `ce-ade` server (`desktop/mcp/dev-server.mjs`) lets an agent inspect a debug build of ce-ade itself.

## 9. Storage

| Data | Location |
| --- | --- |
| Portable settings | `ce-ade.json` in the settings folder |
| Machine settings | `settings.json`, `openai.json` (Tauri store) |
| Open tabs and layout | `state/workspace-state.json` in app data (`state-dev` in a debug build) |
| API keys | OS credential manager |
| Provider logins | Managed by each provider's CLI |
| Daemon chats | `state/chats/*.json` (`state-dev/chats/` in a debug build) |
| Daemon process | `state/daemon/`: copied executable, `daemon.json`, scratch files (`state-dev/daemon/` in a debug build) |
| Remote access | `state/connect/`: `connect.json`, `identity.json` and receipts (`state-dev/connect/` in a debug build) |
| Older leftover chats | Copied into `state/chats/` when opened. |
| AI Chat and Chat Mode | JSON files. Syncing through the settings folder is optional. |
| Code graph, chat page cache | App cache folder. Can be rebuilt. |
| Project configuration | `.ce-ade/`: rules, skills, tasks, MCP servers, ignore files |

On Windows, app data is `%LOCALAPPDATA%\ce-ade`. Debug builds use `ce-ade-dev`. Older daemon chat files may still use an earlier name for the `link` field. Load reads that field as `link` and writes `link` on the next save.

## 10. Remote access (`connect/`, `relay/`, `companion/`)

A [Pilot connects to a Host](Pilot-Host-Architecture.md) through a relay. A desktop can act as both at once, even with its window closed. Its existing daemon handles both roles.

```mermaid
flowchart LR
  subgraph P["Pilot: desktop"]
    Panel["Connect, Projects and agent tabs"] --> PD["Daemon: connect/pilot.rs"]
  end
  Phone["Pilot: Companion on a phone"]
  subgraph H["Host"]
    HD["Daemon: connect/host.rs"] --> Sharing["agents/sharing"] --> Work["Chats, worktrees, files, runs"]
  end
  PD <--> Relay["Relay: relay/pairing.mjs"]
  Phone <--> Relay
  Relay <--> HD
```

| Part | Code | Does |
| --- | --- | --- |
| Settings and state | `connect/mod.rs` | `connect.json`: name, relay, trusted Companion origin, shared projects and devices. One view of it goes to the window and the command line. |
| Identity and encryption | `connect/wire.rs` | Signing and agreement keys in `connect/wire/storage.rs`, the pairing link and the match code |
| Relay connection | `connect/relay.rs` | Keeps the socket open and reconnects |
| Host | `connect/host.rs` | Codes, approval, access levels, queued messages, receipts, notifications |
| Pilot | `connect/pilot.rs` | Joins a Host and forwards requests from the window |
| Window and terminal | `connect/desktop.rs` | The `connect` command, starting at login, `ce-ade daemon` |
| What a device can do | `agents/sharing.rs` | Every request with the access it needs, in `Request::needs` |
| Pairing | `components/Panels/ConnectPanel/`, `lib/stores/connect.ts` | Pairing, devices and computer selection |
| Shared projects | `ProjectsPanel/host-projects.ts`, `ConnectPanel/RemoteWorkspace.tsx` | The Host catalog feeds Projects, EditorTabs, AgentChat and AgentTranscript. Chat and file commands stay on the paired connection. |
| Remote files | `lib/connect/host-files.ts`, `lib/connect/transfers.ts`, `transfer.rs`, `agents/sharing/transfer.rs` | The built-in `ExplorerPanel` takes the files of the selected worktree as its `host`. Transfers go in pieces of 256 KiB and never pass half a file to a project. |
| Phone | `companion/src/lib/{relay,daemon,feed}.ts` | The same protocol in the browser. The desktop uses `daemon.ts` too. |
| Relay | `relay/` | Forwards encrypted frames on `/api/v5/relay`. Keeps routing state in memory. |
| Static site | `companion/out/` | Serves the mobile client and its update manifest from a separate trusted origin. The build pins one relay. |

Renaming the roles does not require pairing again. Connect reads existing v5 pairings and preserves device IDs and access levels. The next save uses `pilot`, `host` and `pilotPin`.

Upgrading from v4 to v5 requires fresh pairing. The desktop retains project settings and existing P-256 keys. The new computer ID fingerprints both the P-256 and ML-DSA-65 signing keys. V4 grants, push subscriptions, links, relay paths and phone connection lists cannot authorize v5 sessions. The user must allow each new Host ID and pair again.

The static P-256 ECDH channel carries only an offer and answer. The Host signs its fresh P-256 and ML-KEM-768 public keys, the match commitment, session identifiers, identities and nonce with both signing keys. The Pilot verifies the signatures and owner fingerprint, encapsulates to that ML-KEM key and signs the answer with ML-DSA-65. The answer binds the offer hash, both nonces, its ephemeral P-256 key, KEM ciphertext and Pilot signing key. Each side uses HKDF-SHA-256 with the transcript hash as salt, the fixed-width P-256 and ML-KEM shared secrets as input, and the v5 label and ordered device keys as context. The resulting directional AES-256-GCM keys protect the Pilot's finish message, including the invitation token and name. The Host checks that message before granting access. Subsequent connections require the pinned Pilot signing key as well as the P-256 device key.

The relay sees routing metadata and can disrupt service. Transport TLS, VAPID and browser Web Push have independent cryptography. The hybrid protocol is specific to Connect and needs independent review.

- **Pairing.** The Host makes an offer that works once, for five minutes. The link contains the Host's identity, so it pairs at once. The nine digits do not, so both screens show a match code and the user confirms the match on both devices.
- **Registration.** A Host must have its computer ID in `COMPANION_DESKTOP_IDS` and sign a fresh challenge binding its ID and encryption key with both P-256 and ML-DSA-65. Pilots do not register.
- **Access.** Each Pilot has one level: `phone`, `chat`, `edit` or `full`. Each level includes the ones before it. The Host checks every request, whatever the Pilot shows.
- **Approvals.** A window marks its own turns with `rules.window`. Every paired device may answer what such a turn asks, because its rules already refused what nobody may allow. For a turn from a device, `observe` checks the request against the access of whoever answers. `choices` lists the answers that the Host accepts.
- **Worktrees.** A chat that a device starts in a Git repository gets a managed worktree. The original folder needs `full`. A folder without Git has no worktrees, so agents only read it unless the device has `full`.
- **Ownership.** A managed worktree belongs to the project that it was made from (`git::worktrees::managed_for`). That is how the Host's own Projects panel lists chats that a device started.
- **Transfers.** Uploaded pieces wait in `uploads/` of the daemon's state folder, apart for each device. `place` checks the size and SHA-256, then gives the finished file its name. Protected names such as `.env` and `.git` travel in neither direction. Images of a message use the same uploads.
- **Changes run once.** A change has an operation ID and a receipt that is written before it runs. After a lost connection the Pilot asks for the receipt and never repeats the change by itself.
- **Lifetime.** The daemon does not stop while remote access is on. Turning it off ends the terminals and tasks that devices started.

### Connect identity storage

Each profile retains two P-256 keys and adds an independent ML-DSA-65 signing key. The table covers P-256. The desktop stores the ML-DSA seed using current-user DPAPI, Keychain or Secret Service. The relay receives only public keys and signatures. The static phone client prefers native non-extractable ML-DSA. Its software fallback keeps a seed encrypted under a non-extractable AES-256-GCM key and decrypts it briefly to sign.

| Platform | New identity | Existing identity or unsupported hardware operation |
| --- | --- | --- |
| Windows | Non-exportable keys in the CNG Platform Crypto Provider when available | Current-user DPAPI ciphertext |
| macOS | Secure Enclave keys when available | Login Keychain entries |
| Linux | Desktop Secret Service through `/usr/bin/secret-tool` | Same |
| iOS and Android browsers | Non-extractable Web Crypto ECDH key in IndexedDB | The browser must restore a non-extractable key |

Hardware support is checked separately for signing and agreement. The daemon verifies the operation after reopening each new key. The static phone site cannot require Secure Enclave or Android Keystore backing. A compromised endpoint or trusted site could still use a key while it is unlocked. Protect the OS account and Companion deployment.

On the next daemon start, the original public coordinates must match both private keys before migration. The daemon reopens and verifies both replacements before atomically replacing `connect/identity.json` with public keys and OS references or encrypted blobs. Upgrading a protected v1 identity adds an OS-protected ML-DSA seed once and changes the ID. A damaged v2 record fails closed. Old copies in backups may still contain private keys. If exposure is suspected, revoke the old computer ID and provision a fresh identity and pairings.

For a missing or locked key store, restore access as the original OS user and restart the daemon. On Linux, install the libsecret tools and provide an unlocked Secret Service session. Connect stops if a recorded key cannot be recovered. Copying the state folder alone does not migrate a protected identity.

## 11. Build and release

| Step | How |
| --- | --- |
| Development | `pnpm tauri dev` starts Vite on port 1421 and the native app |
| Release | A version change in `package.json` on `main` triggers the GitHub Actions build for Windows |
| macOS | `pnpm build:app` |
| Updates | The Tauri updater reads signed releases from GitHub |
