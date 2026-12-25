# ce-ade architecture

ce-ade is a Tauri 2 desktop app. A React UI runs in a webview, and a Rust process does all file, git, process and credential work. Coding agents are separate CLIs that Rust starts and supervises.

```mermaid
flowchart TD
  UI["React UI"] -->|"invoke()"| Rust["Rust backend"]
  Rust -->|"events / channels"| UI

  Rust --> Turn["Agent turn"]
  Turn --> Paseo["Paseo runtime (default)"]
  Turn --> ACPX["ACPX runtime"]
  Paseo --> CLIs["Provider CLIs: Codex, Claude, Copilot, ..."]
  ACPX --> CLIs
  CLIs -->|"tool calls"| MCP["MCP servers"]
  MCP -->|"loopback"| Rust

  Rust --> GW["Vercel AI Gateway: AI Chat, completions"]
  Rust --> OS["git, files, terminals, tasks, language servers"]
  UI <-->|"encrypted WebSocket"| Relay["Companion relay"] <--> Phone["Phone"]
```

## 1. Terms

| Term | Meaning | Examples |
| --- | --- | --- |
| **Provider** (agent) | The CLI that talks to a model and edits code. It has its own login. | Codex, Claude |
| **Runtime** | The layer ce-ade uses to start a provider and stream its session. | Paseo, ACPX |
| **Work mode** | How ce-ade instructs or orchestrates a turn. | Agent, Plan, Swarm |
| **Permission mode** | What a turn may do without asking. | Read only, edit project, full access |

## 2. Frontend (`frontend/`)

React 19, TypeScript, Vite 8, Tailwind 4, Zustand (state), Monaco (editor), xterm (terminal).

| Part | Location | Does |
| --- | --- | --- |
| Entry | `src/main.tsx` | Picks what to load from the window label and launch arguments |
| Main window | `pages/Workbench.page.tsx` | Editor, panels, Agent Chat and Chat Mode |
| Lightweight window | `pages/Dumb.page.tsx` | Files, search and temporary chat, without restoring a project session |
| Agent Chat | `components/Agent/` | Composer, transcript, approvals, questions, plans, Swarm and Cheap cards |
| Chat Mode | `components/ChatMode/` | General AI chat with its own projects and files |
| Panels | `components/Panels/` | Explorer, search, source control, pull requests, tasks, terminal, usage and others |
| State | `lib/stores/` | One Zustand store per area. `agents.ts` is the core of Agent Chat. |
| Backend calls | `lib/git-client.ts`, `agent-client.ts`, `chat-client.ts`, `workbench-client.ts` | Typed wrappers around `invoke` |

Settings and detached browser tabs open in their own windows. Each window has a separate JavaScript runtime, so windows do not share stores.

## 3. Frontend ↔ backend

- **Request:** component → store → client wrapper → `invoke("command")` → Rust command → result.
- **Push:** Rust emits events such as `agent-event`, `agent-permission-request`, `fs-changed` and `index-ready`. Turn events go only to the window that started the turn.
- **Commands** are registered in `src-tauri/src/lib.rs`. **Shared types** live in `types/`.

## 4. Backend (`src-tauri/src/`)

| Area | Modules | Does |
| --- | --- | --- |
| Startup and windows | `lib.rs`, `windows.rs`, `cli.rs` | Plugins, commands, window ownership, launch arguments, shutdown |
| Agents | `agents.rs`, `agents/` | Sessions, turns, runtimes, Cheap, Swarm |
| Agent rules and access | `agent_rules.rs`, `agent_ignore.rs`, `agent_permissions.rs` | Project rules, hidden files, remembered approvals |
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

Both runtimes implement one Rust trait, `AgentBackend` (`agents/backend.rs`): `start`, `send`, `cancel`, `set_model`. Both produce the same ACP-style events, so the UI does not depend on the runtime.

| | **Paseo** (default) | **ACPX** |
| --- | --- | --- |
| Code | `agents/paseo.rs`, `agents/paseo/bridge.mjs` | `agents.rs` |
| What runs | One private, shared Paseo daemon behind a Node bridge | An `acpx` CLI process per turn, which reaches the provider through an ACP adapter |
| Transport | JSON lines over stdin/stdout | JSON events on stdout. Turns that may need approval run in a PTY. |
| Install | Pinned version, installed from Settings with npm | Found on PATH, with `npx` as a limited fallback (full access only) |
| Agents | The seven built-in providers | Built-in providers and custom agents |
| Used for | Normal chats | Normal chats when selected. Always used for Cheap, Swarm, commit messages and PR descriptions. |
| Chat files | `state/paseo-chats/` in app data | `~/.acpx/sessions/` |

- The runtime is chosen in Settings → Agents.
- A chat with messages stays on the runtime it started with. Only an empty chat can move.
- **Native Codex** (`agent_runtime/`, `agents/native.rs`) talks directly to `codex app-server`. It is compiled in but disabled (`CHAT_ENABLED = false`).

## 6. Providers

### Coding agents

These edit code and use tools. Each uses its own CLI and account.

| Provider | ID | Paseo | ACPX |
| --- | --- | :---: | :---: |
| Codex | `codex` | ✓ | ✓ |
| Claude | `claude` | ✓ | ✓ |
| GitHub Copilot | `copilot` | ✓ | ✓ |
| OpenCode | `opencode` | ✓ | ✓ |
| Pi | `pi` | ✓ | ✓ |
| Antigravity | `antigravity` | ✓ | ✓ |
| Grok Build | `grok-build` | ✓ | ✓ |
| Custom agents | User-defined | – | ✓ |

### Model gateway

AI Chat, Chat Mode, temporary chat, inline completion and generated worktree names use **Vercel AI Gateway**, not a coding agent. The UI builds requests with the AI SDK, and Rust sends them and streams the response back.

Rust also has key slots for OpenRouter, Cloudflare, Requesty and LiteLLM, but requests currently go only to Vercel.

## 7. What happens in an agent turn

1. The composer collects the prompt, attachments, model, work mode and permission mode.
2. `stores/agents.ts` calls `agent_prompt`. Cheap calls `cheap_prompt` and Swarm calls `swarm_prompt`.
3. Rust checks that this window owns the chat, then waits if another editing turn is using the same checkout.
4. Rust picks the runtime.
5. Rust prepares the prompt with project rules, task guidance, ignore rules and security scope. Simple mode skips rules, task guidance and MCP servers.
6. The runtime starts or resumes the provider session with the turn's MCP servers.
7. Text, reasoning and tool calls stream back as `agent-event`. The store batches them into the transcript.
8. Approval requests and questions pause the turn until they are answered.
9. The turn ends. Rust returns the result and the files changed, and the chat is saved.

### Work modes

| Mode | Behavior | Paseo | ACPX |
| --- | --- | :---: | :---: |
| Agent | Does the task with the selected permissions | X | X |
| Plan | Read only. Produces an editable Markdown plan. | X | X |
| Ask | Read only. Answers questions. | X | X |
| Debug | Gathers evidence before making a fix | X | X |
| Simple | Minimal prompt, without rules, skills or MCP servers | X | X |
| Cheap | A cheaper model does routine work, then the selected model reviews and finishes | – | X |
| Swarm | A planner splits the work, up to six specialists run in parallel, then the lead integrates and verifies. Can use drafts or git worktrees. | – | X |

### Permissions

Approval requests from both runtimes go to `agents/access.rs`, which checks in this order:

1. Protected files or a blocked path → **deny**
2. Remembered "never" → **deny**
3. Allowed project file access, or a remembered "always" in full access → **allow**
4. Read-only mode → **deny**
5. Anything else → **ask the user**

This covers only the calls a provider submits for approval. On ACPX, full access without "always ask" rules skips the interactive approval step.

## 8. Agent tools (MCP)

Rust builds the server list for each session. Built-in servers are small stdio processes that call back into the running app over loopback.

| Server | Gives the agent | Available |
| --- | --- | --- |
| `tasks` | Run and read tasks from `.ce-ade/tasks.yml` | When the project has tasks |
| `ce-ade-browser` | Control embedded browser tabs | By default |
| `ce-ade-questions` | Ask the user a question | By default |
| `ce-ade-computer` | Control desktop windows, mouse and keyboard | If enabled |
| `ce-ade-codemode` | Run short sandboxed JavaScript over project, git and code graph reads. Full mode also allows changes. | If enabled |
| User, project and plugin servers | Anything else | From Settings, `.ce-ade/mcp.json` and plugins |

The separate `ce-ade` server (`mcp/dev-server.mjs`) lets an agent inspect a debug build of ce-ade itself.

## 9. Storage

| Data | Location |
| --- | --- |
| Portable settings | `ce-ade.json` in the settings folder |
| Machine settings | `settings.json`, `openai.json` (Tauri store) |
| Open tabs and layout | `state/workspace-state.json` in app data |
| API keys | OS credential manager |
| Provider logins | Managed by each provider's CLI |
| Agent chats | See the runtime table in section 5 |
| AI Chat and Chat Mode | JSON files. Syncing through the settings folder is optional. |
| Code graph, chat page cache | App cache folder. Can be rebuilt. |
| Project configuration | `.ce-ade/`: rules, skills, tasks, MCP servers, ignore files |

On Windows, app data is `%LOCALAPPDATA%\ce-ade`. Debug builds use `ce-ade-dev`.

## 10. Companion (`companion/`)

A Next.js phone app and WebSocket relay, deployed separately.

- The desktop and phone both connect out to the relay. Message contents are encrypted between them.
- The phone can view shared project chats and, if allowed, send prompts, answer approvals and stop turns.
- Agents, files and keys stay on the desktop, which must be running.

## 11. Build and release

| Step | How |
| --- | --- |
| Development | `pnpm tauri dev` starts Vite on port 1421 and the native app |
| Release | A version change in `package.json` on `main` triggers the GitHub Actions build for Windows and Linux |
| macOS | `pnpm build:app` |
| Updates | The Tauri updater reads signed releases from GitHub |
