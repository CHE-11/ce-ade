# ce-ade

ce-ade is a heavily opintionated Agentic Development Environment. You add the folders you work in as projects, open one, and get a quiet editor, a fast file index, terminals, Source Control, and an agent panel in the same window. Built-in agents run in ce-ade's own background service, which starts Codex, Claude, Copilot, OpenCode, Pi, Antigravity, and Grok Build through each agent's CLI.

While the primary focus is for a sole developer coding factory, the workspace can be treated as an agentic platform where you can conduct many agents to do whatever you may need, not just code. 


Project Goals:
- Isolation
  - Eliminate ai agents from primary workspace
- Ownership and independence
  - Maintain full control over the UI and user experience.
  - Develop and release features independently of third-party release cycles.
  - Retain architectural freedom without inheriting unnecessary external constraints.
  - Maintain full control over agent modes, capabilities, and behavior.
  - Have a launchpad to test ai functionlity without starting from scratch.
- Performance and extensibility
  - Minimize token consumption without compromising agent effectiveness.
  - Enable rapid feature development while minimizing regression risk.
- User experience
  - Keep the editor a first-class experience alongside AI agents.
  - Support seamless synchronization of settings and preferences through the user's preferred cloud provider.
  - Make remote access and switching between computers seamless.


**EVERYTHING AFTER THIS IS AI GENERATED**
---

## Projects

A project is a folder on disk. **Open project** adds it to the list, and the project switcher in the top bar moves between them. Each project remembers its open tabs, layout, and agent sessions. Pin the ones you use most so they stay at the top.

## The editor

Files open in [Monaco](https://microsoft.github.io/monaco-editor/), the editor used by VS Code. Click a file in the explorer for a preview tab, and double-click or edit it to keep the tab. A dot marks unsaved changes, and closing a tab with changes asks first. Saves are atomic and keep the file's line endings and byte order mark. If the file changed on disk after you opened it, ce-ade asks before overwriting it.

Font, tab size, word wrap, the minimap, whitespace, auto save, and format on save are in **Settings → Editor**.

## Quick index

`Ctrl+P` opens any file in the project by fuzzy name. The index respects `.gitignore` and skips build folders. In the same box:

- `>` runs a command
- `@` jumps to a symbol in the open file
- `:` goes to a line
- `#` searches file contents

`Ctrl+Shift+F` opens the Search panel, which streams ripgrep results as they arrive and can replace across files.

## Agents

The **AI History Panel** lists API chats with a chat bubble and project agent sessions with provider icons. Choose **New API chat** to open AI Chat. It sends the conversation, and any files or selection you attach, to Vercel AI Gateway over HTTP and streams the reply. It can read what you attach and it does not change files. OpenRouter, Cloudflare AI Gateway, Requesty, and LiteLLM are listed in **Settings → AI Chat** as coming soon. Keys stay in the operating system's credential manager. Conversation history follows App Config. AI Chat does not use a coding agent.

The agent panel sends prompts to ce-ade's background agent service. That service starts the provider CLI in the project folder. Each project gets its own named session per agent, so a conversation picks up where you left it. Replies, thinking, plans, and tool calls stream into the transcript as they happen. Files an agent changes are marked in the explorer and open as a diff.

New chats for Codex, Claude, Copilot, OpenCode, Pi, Antigravity, Grok Build, and custom ACP agents use that service. An older chat that still has messages is copied into the service the next time it is opened. Debug builds keep a separate `ce-ade-dev` service.

**Settings → Agents → Agent runtime** shows whether the service is ready. **Keep agents running after closing ce-ade** lets a turn finish after the window closes. Off stops every agent with the window. After the last window closes and no turn is running, an unused service stops after 60 seconds. While the service is running it shows a tray icon titled **ce-ade daemon**. Right-click **Kill daemon** to stop it if the window is gone.

Type `@` in the composer to attach a file, or press `Ctrl+L` to add the current selection. The chips under the composer pick the agent, model, work mode, and permission mode.

Work modes:

- **Agent** carries out the request with the selected permissions.
- **Ask** stays read only and answers from the code.
- **Debug** gathers evidence, then makes a targeted fix.
- **Simple** chats or edits without project rules, skills, task guidance, or MCP servers.
- **Cheap** uses a cheaper model for routine work, then the selected model reviews and finishes.
- **Swarm** splits the work across specialists, then the lead integrates and verifies.

### Project plans

ce-ade saves each chat plan as Markdown in `.ce-ade/plans/`. Its YAML front matter identifies the agent, session, original turn, status, and creation and update dates. Move this folder with the project. ce-ade imports available plans from older local storage when it loads the project. Review the files for sensitive content before committing or sharing them.

Use **New plan** to write a draft yourself, ask for a plan in any mode, or start a message with `/plan` to request planning without implementation. This does not switch modes. Older Plan chats and presets open in read-only Ask.

Drop a project Markdown file onto **Attach plan** or click to choose one. Choose a readable `.md`, `.markdown`, or `.mdown` file up to 256 KiB, not a protected or ignored file or a symbolic link. ce-ade stores a relative link and reads the original at the start of every turn, including queued turns. You and the agent can edit the attached plan even in read-only modes. Edits go back to the original, preserving its YAML front matter. If it changes on disk, copy any unsaved edits before reloading it. Clearing the link leaves the original in place.

An agent can save a plan or checklist with the full Markdown between separate lines `<!-- plan-update -->` and `<!-- /plan-update -->`. It can link a file with `<!-- plan-attach: docs/plan.md -->`, detach with `<!-- plan-clear -->`, or close a fully checked update with `<!-- plan-complete -->`. Ordinary replies and fenced examples are not saved. Standalone files remain outside cleanup.

Active plans never expire. Completed plans older than 14 days move to `.ce-ade/plans/archive/`. Discarding a draft archives it; archiving or deleting a chat archives all its plans. Use **Sidekick → Plan** to open either folder or **Clear archive** to move archived chat plans to the system trash after confirmation.

### Permission modes

- **Read Only** reads the primary and included projects. It does not edit, install, or open environment access or credentials.
- **Read and Edit** edits the primary project and included projects marked Edit.
- **Full Access** allows read, write, command, and computer access across this computer. Always-ask rules in Agent settings still apply.
- **Custom Policy** uses JSON rules from **Settings → Agents** and still respects project Read toggles.

Install the agent's CLI and sign in through that CLI. ce-ade does not store provider logins. Pi also needs Node.js on PATH. A custom agent is any program that speaks the Agent Client Protocol over stdio. Add its command in **Settings → Agents**.

## Source Control

The Source Control panel keeps every git feature from ce-ade, scoped to the open project. Nested repositories are listed as a tree. Each one shows its branch, local changes, and how far it is ahead of or behind its upstream.

- **Pull all** fast-forwards each repository's default branch and skips dirty working trees.
- **Push all** pushes every repository that is ahead.
- Commit from the box under the changes, or let **Generate** draft the message.
- Changed files open as side-by-side diffs in the editor.
- The commit graph and pull requests open as editor tabs.

ce-ade runs the `git` on your PATH, so pushes and pulls use your SSH keys and Git Credential Manager. To publish to GitHub, install the [GitHub CLI](https://github.com/cli/cli#installation) and run `gh auth login`.

## Settings

### App Config

In **Settings → App**, choose **Browse** and select a private folder. An empty folder receives your current configuration. Selecting a folder with an existing `ce-ade.json` opens that configuration. **Reset to default** returns to the local configuration and leaves your previous folder intact.

| Entry | Contents |
| --- | --- |
| `ce-ade.json` | Preferences, keybindings, prompts and project groups |
| `ce-ade.css` | Theme overrides |
| `skills-and-plugins/skills/` | Shared skills |
| `skills-and-plugins/plugins/` | Installed packages and portable plugin preferences |
| `ai/` | Conversations, deletion records and saved agent transcripts |
| `ai/chat-mode-ai-chats/` | Chat Mode projects, files and conversations |

On Windows the default is `%LOCALAPPDATA%\ce-ade\config`. Workspace state and local profiles use sibling folders `state` and `local`. Debug builds use a separate `%LOCALAPPDATA%\ce-ade-dev` folder with their own `config` and `state-dev` folders. Credentials and plugin execution approvals stay on each machine.

To share settings with MEGA, select an empty synced folder on the first computer. Wait for it to finish syncing before selecting that same folder on the second computer. Keep access private. Conversations can include source code and sensitive messages. Review plugins before enabling them on another computer. Use **Locate folder** to link local project paths.

Older builds kept `skills` and `plugins` directly in App Config. ce-ade moves both into `skills-and-plugins` when it starts, and relinks a project saved from the old skills folder. If a file there is in use, the old folder keeps working until the next try. Update ce-ade on every computer that shares the folder, because an older build only looks in the old place.

ce-ade copies older history and plugin files when safe and leaves originals in place. For conflicts, review the paths under **Settings → App** and choose which version to keep. You can keep both versions of a chat. If storage is unavailable, reconnect it and choose **Retry migration**. Open chat history again to recover queued replies. Keep the `ai/deleted` folder to prevent deleted conversations from reappearing.

**Settings → App → App Config → Automatically save chats in App Config** controls Agent Chat, the AI Chat sidebar and Chat Mode on this computer. When off, new messages stay local. Copies already in App Config remain there. When enabling autosave, choose **Keep history local (recommended)** to sync only brand-new conversations. Replies in older conversations stay local too.

**Move all history** transfers local sidebar and Chat Mode conversations for this App Config and copies visible messages from enabled agents as you open each project. Folder sync can share these messages with other computers. Received agent chats appear in Projects and the AI History Panel. **Continue on this machine** creates a new local draft for review. Live provider sessions and permissions stay on the original machine. **Summarize into a new draft** asks the chat’s agent to generate an unsent handoff of up to 3,000 characters. Set the source limit in **Settings → App → App Config** (default 16,000 characters, maximum 48,000).

## Repository layout

| Project | Contents |
| --- | --- |
| [companion/](companion/README.md) | Hosted phone app |
| [desktop/](desktop/) | Tauri app with the React UI in `frontend/`, Rust in `src-tauri/` and shared IPC types in `types/` |
| [relay/](relay/README.md) | Standalone relay service |

Run the commands below from the repository root. The pnpm workspace covers Desktop and the development tools in [`desktop/mcp/`](desktop/mcp/MCP.md). The `scripts/` folder holds release tooling and tests across projects. Companion and Relay keep their own lockfiles. For local development on either one, run `pnpm --dir companion install` or `pnpm --dir relay install`.

## Run it

- `pnpm install` installs the desktop and MCP dependencies.
- `pnpm tauri dev` runs the app in development mode.
- `pnpm build:exe` builds the Windows installer.
- `pnpm build:app` builds the macOS app.

### Rust cache maintenance

In the Tasks panel, **Quick Clean** clears incremental compilation caches and temporary Rust archives of any age. The next build recompiles affected code. Compiled dependencies, executables, installers and Provider Gate results stay in place. **Cargo Clean** still removes the entire Cargo target directory.

**Run Dev** and **Run Dev Hidden** check for maintenance one minute after startup, then hourly. At most once every 24 hours, they clear only caches and archives whose entire contents have gone seven days without modification. The last successful check is recorded in `desktop/src-tauri/target/.ce-ade-cache-maintenance`. The timer stops with the dev server.

Both modes cover the main debug and release profiles and the separate Provider Gate and agent CLI test debug builds under `desktop/src-tauri/target`. If Cargo holds a build lock, Quick Clean asks you to retry and automatic maintenance waits for the next check. Linked directories are excluded. The helper builds independently with no external dependencies.

## Live Swarm test

On Windows, `node scripts/test-swarm-live.mjs --live` uses the signed-in Codex account through ce-ade's agent service and consumes provider usage. It requires the native build dependencies and Node.js with TypeScript stripping. Ordinary test runs skip it.

The test gives solo and Swarm the same two-file arithmetic request under `desktop/src-tauri/target`. It compares a correct solo draft with the full Swarm workflow through independent review, integration and a read-only lead summary. Only the expected fixture edits can receive automatic test approval. The test then reintroduces one error, runs validation, routes the diagnostic to a repair worker and checks the result again.

The comparison reports elapsed time and provider token totals before the repair round. It measures coordination overhead on a small task. Cache hits, provider load and retries can affect the numbers.

### Multi-file benchmark

Run `node scripts/test-swarm-live.mjs --live --matrix` separately on Windows. This uses up to eight live requests. It compares the default author with a second model from the same account, preferring a mini or nano model if advertised. Both use the default model for independent review. The second scenario reverses the order. The runner checks the reported model and prints per-session tokens and elapsed time. A missing second model or missing usage fails the comparison.

Each author gets three files and a migration contract. The feature adds priority delivery to a checkout type, pricing and labels. The refactor renames a domain field while preserving wire keys and a CSV header. The score counts exact expected files, including formatting. The runner never executes generated code. Timings cover the author alone and the author plus review, excluding planning, integration and validation.

One local Windows run with medium effort produced the following results. Each row represents one trial. Sessions ran sequentially with the development app open. Cache state and other machine activity were uncontrolled.

| Scenario | Author | Reviewer | Exact files | Author tokens | Total tokens | Author time | With review |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| Checkout | gpt-6.1-terra | gpt-6.1-terra | 3/3 | 14,908 | 39,251 | 49.3 s | 103.6 s |
| Checkout | gpt-6.3-astra | gpt-6.1-terra | 3/3 | 14,784 | 39,131 | 56.7 s | 104.4 s |
| Invoice | gpt-6.1-terra | gpt-6.1-terra | 3/3 | 14,828 | 39,241 | 39.2 s | 80.3 s |
| Invoice | gpt-6.3-astra | gpt-6.1-terra | 3/3 | 14,701 | 39,138 | 40.1 s | 93.6 s |

The pairs scored equally. Total usage differed by 223 tokens across the two scenarios. These samples are too small to pick a default model or predict savings on larger tasks.

### Swarm estimates and draft decisions

The composer estimates one full wave of parallel work. Enable **Review before dispatch** to see the queued assignments and expected reviews after planning. The estimate excludes the lead, retries and follow-ups. It uses median usage by role from up to 60 completed sessions per provider. Missing roles use that provider’s pooled median. With no samples, Codex uses the small arithmetic benchmark as a reference and other providers show session counts.

Run `node scripts/test-swarm-review.mjs` on Windows to exercise the React controls and native decision command using disposable snapshots. The test uses fixture settings and editor buffers, makes no provider requests and never applies edits to a user project.



## MCP

The debug build can show what is on screen: the workspace, the visible elements, and recent console errors. It is read-only and does not click, commit, or push. Start it with `pnpm tauri dev` (the **Run Dev** task). `pnpm dev` only starts the web page, and that page is not the app.

Open this repo in the installed app and run **Run Dev**. The agent there gets the same tools from `.ce-ade/mcp.json`, and the project rules tell it to use them. The debug window keeps its own tabs and bridges, so it can run beside the installed app.

`pnpm install` in the project root also installs the small server in [`desktop/mcp/`](desktop/mcp/MCP.md).

## Remote access

Work on one computer from another one, or from your phone. There is one way to pair and one background process, the **ce-ade daemon**, on every computer.

```mermaid
flowchart LR
  Desktop["Pilot: ce-ade on another computer"] <-->|encrypted| Relay["Your relay"]
  Phone["Pilot: Companion on a phone"] <-->|encrypted| Relay
  Relay <-->|encrypted| Host["Host: projects, agents and files"]
```

- The **Host** is the computer that shares projects and runs coding agents, terminals and tasks using its own provider accounts.
- The **Pilot** is the phone or computer you use to work on the Host. It needs no copy of the project and no provider sign-in.
- The **relay** is a small web service that you deploy once. It forwards encrypted messages. The phone app runs on a separate trusted static site. No computer has to open a port.

A computer can be both a [Pilot and a Host](Pilot-Host-Architecture.md). Each pairing works in one direction, so pair a second time to control the other way round.

### 1. Deploy the relay

Follow the [relay guide](relay/README.md) to register your computers. For phones, deploy [Companion](companion/README.md) on a separate HTTPS origin. Upgrading from Connect v4 to v5 requires new Host IDs in the relay allowlist and fresh pairing on every device. Restart the updated daemons before collecting their IDs.

### 2. Set up the Host

1. Open **Connect** and enter the relay address and a name for this computer. Add the trusted **Companion site** for QR codes and links. Choose **Save**.
2. Turn on **Host · Allow remote access**. This shares the open project. Add others with **Share a project…**.
3. If you see **Needs relay approval**, choose **Copy computer ID**. Ask the operator to add it to `COMPANION_DESKTOP_IDS` and restart the relay, then choose **Retry**. Pilots need no entry.

Connect protects desktop keys using the OS account. On Linux, install `secret-tool` from libsecret and unlock the desktop Secret Service before starting ce-ade. See [identity storage](ARCHITECTURE.md#connect-identity-storage) for migration and hardware requirements.

The status changes to **Ready**. You can close ce-ade now. Remote access stays on until you turn the switch off. To have it back after a restart, check **Start when I log in**. The computer has to stay awake.

### 3. Pair a phone or a computer

1. On the Host, choose **Pair a device** and select what the new device may do.
2. On the other device:
   - **Phone.** Scan the QR code with the camera and confirm. You can also open the Companion site in the browser and scan or type the code there.
   - **Computer.** Open **Connect**, enter the same relay address, paste the link or type the nine digits under **Pilot · Connect to a Host** and choose **Connect**.
3. If you typed the digits, both screens show the same eight characters. Compare them and choose **Allow** on the Host, then **Codes match** on the Pilot. The QR code and the link connect without this step, so treat the link like a password.

A code or link works once, for five minutes. Later connections need no code.

| Access | What the device may do |
| --- | --- |
| **Chats** | Start chats, answer questions and approvals, read files. Agents work in their own Git worktrees. |
| **Chats and edits** | Also edit, commit and sync in those worktrees. |
| **Full control** | Also change the original folders, use terminals and tasks, merge and publish. It can do what you can do on that computer. |

A device sees all shared projects and their chats. A shared folder without Git has no worktrees. Agents can only read it, unless the device has **Full control**. You can change the access of a device at any time in **Connect**. It applies at once.

### 4. Work on the other computer

On a desktop Pilot, choose **Open** next to the Host in **Connect**, or select it in **Projects**. Expand a shared project to open a chat in an editor tab. Choose **New agent chat** on the project row to start a chat in that project. The composer lists the providers installed on the Host. Opening a chat or switching providers automatically loads the available models from that computer. The thinking menu follows the selected model. Choose **Refresh models** to retry or update the list after changing accounts on the Host.

In **Projects → Project tree settings → Computer view**, choose **Selector** (the default) to see one computer at a time. **Flat list** mixes all projects and shows the computer name under remote projects. **Group by computer** gives each computer a collapsible group. This setting becomes available when you have a relay and a paired Host.

Use **Files** and **Changes** in the tab bar to work on the Host. With **Full control**, open **Terminal** or **Tasks** to see Connect sessions for the selected Host project or chat worktree. Check the computer and folder at the top of the panel before running a command. **Alt+Left** returns to your local tabs and terminals.

On a phone, open the Companion site and select the computer. All devices see the same chats, and closing one of them does not stop a running turn.

To revoke access, find the device under **Paired Pilots** on the Host and choose **Remove access**. **Forget** on a Pilot only removes the Host from that device's list.

The [daemon guide](desktop/frontend/src/components/Docs/docs/daemon.mdx) covers shortcuts, drafts, saved data and what to do when a connection fails. You can also read it in the app under **Documentation**.

### Run a server without a desktop

`ce-ade daemon` does the same from a terminal. The Windows installer adds `ce-ade` to your user `PATH`. Elsewhere, put the executable on `PATH` as `ce-ade` or use its full path. Sign in to the provider CLIs as the user who runs it.

```sh
# Ask the relay operator to allow this computer ID before starting
ce-ade daemon id
ce-ade daemon start --relay https://relay.example.org --companion https://phone.example.org --project /srv/project

# Pair a device. Shows a link and a code, and asks before it lets a typed code in.
ce-ade daemon pair --access edit
```

| Command | Result |
| --- | --- |
| `start [--relay URL] [--companion URL] [--project PATH ...] [--name NAME]` | Turns remote access on. Later starts keep the settings. |
| `pair [--access chat\|edit\|full]` | Pairs one device. The default is `edit`. |
| `status`, `devices`, `id` | Show the connection, the paired devices or this computer's relay ID |
| `access DEVICE chat\|edit\|full`, `forget DEVICE` | Change or remove a device |
| `stop` | Turns remote access off. Agents and pairings stay. |

`start` returns as soon as the daemon is connected, and the daemon keeps running. Each `--project` list replaces the previous one. The desktop on the same computer uses the same daemon and settings. To open a folder named `daemon` in the desktop, use `ce-ade -- daemon`.

### Update from an earlier version

Existing Connect v5 pairings keep working with the Pilot and Host names. The instructions below apply to the older standalone service.

Earlier versions had a separate Node.js host, server tokens, computer pairing and phone pairing. All of them are gone, and Node.js is no longer needed for remote access on the Host. ce-ade keeps the identity, projects and worktrees of an earlier host, with remote access turned off. Update ce-ade on every computer, deploy the current relay, turn remote access on and pair each device again.

## Test two computers on one desktop

Use **Run Dev Pair** in Tasks. It starts a local relay, opens a Pilot window and a Host window, and pairs them. Each has its own settings, identity, daemon and Git checkout. The ordinary debug app can stay open. If it is running, the pair shares its Vite server and native rebuilds. Rust changes restart the pair, so save edits first.

- **Run Dev Pair Manual** uses the same local relay and leaves the pairing to you. Choose **Pair a device** in the Host window and enter the code in the Pilot window. Pairings are kept between runs. To pair again, remove the device on both sides first.
- **Run Dev Pair Hosted** uses your HTTPS relay. Set `CE_ADE_PAIR_ORIGIN` before the launch or enter the address in **Connect** in both windows. Add the debug Host's computer ID to the hosted relay's allowlist.
- Run one pair at a time. The local relay uses port 1425. The tasks need Node.js 24 and the relay dependencies (`pnpm --dir relay install`).

The two repositories are in `desktop/src-tauri/target/dev-pair/workspaces` and stay between runs. Treat them as disposable. Set `CE_ADE_PAIR_ROOT` to a fresh directory to start over. Provider CLIs use the same sign-ins and quotas as the installed app.

| Check | What it covers |
| --- | --- |
| **Connect Tests** | Real daemons and the production relay code: pairing, access levels, shared chats, Git review and the command line |
| **Dev Pair UI Tests** | Two hidden WebView2 windows on Windows that pair in **Connect**, chat, edit a file, lose the connection and remove access, in light and dark |
| **Dev Pair Tests** | The start of the pair, its checkouts and its reconnect, without windows |
| `node scripts/run-dev-pair.mjs --scenario` | Opens the two windows, drops the relay, checks that both return and exits. Stop a running pair first. |

The tests use a fake provider and need the debug build. Before you rely on unattended access, follow the [checks with real devices](companion/workspace-checks.md).

## Mobile chat

The phone app, **Companion**, is an independently hosted static site. Add it to the Home Screen to use it like an app. An iPhone needs that for notifications, so add it before you pair and scan the code inside the app. The [Companion guide](companion/README.md) covers the deployment and the phone.
