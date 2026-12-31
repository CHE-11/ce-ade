# ce-ade

ce-ade is a desktop editor built around coding agents. You add the folders you work in as projects, open one, and get a quiet editor, a fast file index, terminals, Source Control, and an agent panel in the same window. Built-in agents run in ce-ade's own background service, which starts Codex, Claude, Copilot, OpenCode, Pi, Antigravity, and Grok Build through each agent's CLI.

Project Goals:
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

AI Chat is a separate side panel. It sends the conversation, and any files or selection you attach, to Vercel AI Gateway over HTTP and streams the reply. It can read what you attach and it does not change files. OpenRouter, Cloudflare AI Gateway, Requesty, and LiteLLM are listed in **Settings → AI Chat** as coming soon. Keys stay in the operating system's credential manager. Conversation history follows App Config. AI Chat does not use a coding agent.

The agent panel sends prompts to ce-ade's background agent service. That service starts the provider CLI in the project folder. Each project gets its own named session per agent, so a conversation picks up where you left it. Replies, thinking, plans, and tool calls stream into the transcript as they happen. Files an agent changes are marked in the explorer and open as a diff.

New chats for Codex, Claude, Copilot, OpenCode, Pi, Antigravity, Grok Build, and custom ACP agents use that service. An older chat that still has messages is copied into the service the next time it is opened. Debug builds keep a separate `ce-ade-dev` service.

**Settings → Agents → Agent runtime** shows whether the service is ready. **Keep agents running after closing ce-ade** lets a turn finish after the window closes. Off stops every agent with the window. After the last window closes and no turn is running, an unused service stops after 60 seconds. While the service is running it shows a tray icon titled **ce-ade daemon**. Right-click **Kill daemon** to stop it if the window is gone.

Type `@` in the composer to attach a file, or press `Ctrl+L` to add the current selection. The chips under the composer pick the agent, model, work mode, and permission mode.

Work modes:

- **Agent** carries out the request with the selected permissions.
- **Plan** stays read only and writes an editable Markdown plan.
- **Ask** stays read only and answers from the code.
- **Debug** gathers evidence, then makes a targeted fix.
- **Simple** chats or edits without project rules, skills, task guidance, or MCP servers.
- **Cheap** uses a cheaper model for routine work, then the selected model reviews and finishes.
- **Swarm** splits the work across specialists, then the lead integrates and verifies.

Permission modes:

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

On Windows the default is `%LOCALAPPDATA%\ce-ade\config`. Workspace state, temporary plans and local profiles use sibling folders `state`, `temp` and `local`. Debug builds use a separate `%LOCALAPPDATA%\ce-ade-dev` folder with their own `config` and `state-dev` folders. Credentials and plugin execution approvals stay on each machine.

To share settings with MEGA, select an empty synced folder on the first computer. Wait for it to finish syncing before selecting that same folder on the second computer. Keep access private. Conversations can include source code and sensitive messages. Review plugins before enabling them on another computer. Use **Locate folder** to link local project paths.

Older builds kept `skills` and `plugins` directly in App Config. ce-ade moves both into `skills-and-plugins` when it starts, and relinks a project saved from the old skills folder. If a file there is in use, the old folder keeps working until the next try. Update ce-ade on every computer that shares the folder, because an older build only looks in the old place.

ce-ade copies older history and plugin files when safe and leaves originals in place. For conflicts, review the paths under **Settings → App** and choose which version to keep. You can keep both versions of a chat. If storage is unavailable, reconnect it and choose **Retry migration**. Open chat history again to recover queued replies. Keep the `ai/deleted` folder to prevent deleted conversations from reappearing.

**Settings → App → App Config → Automatically save chats in App Config** controls Agent Chat, the AI Chat sidebar and Chat Mode on this computer. When off, new messages stay local. Copies already in App Config remain there. When enabling autosave, choose **Keep history local (recommended)** to sync only brand-new conversations. Replies in older conversations stay local too.

**Move all history** transfers local sidebar and Chat Mode conversations for this App Config and copies visible messages from enabled agents as you open each project. Folder sync can share these messages with other computers. Received agent chats appear in Projects and Agent history. **Continue on this machine** creates a new local draft for review. Live provider sessions and permissions stay on the original machine. **Summarize into a new draft** asks the chat’s agent to generate an unsent handoff of up to 3,000 characters. Set the source limit in **Settings → App → App Config** (default 16,000 characters, maximum 48,000).

## Run it

- `pnpm install` in the project root installs dependencies.
- `pnpm tauri dev` runs the app in development mode.
- `pnpm build:exe` builds the Windows installer.
- `pnpm build:app` builds the macOS app.

### Rust cache maintenance

In the Tasks panel, **Quick Clean** clears incremental compilation caches and temporary Rust archives of any age. The next build recompiles affected code. Compiled dependencies, executables, installers and Provider Gate results stay in place. **Cargo Clean** still removes the entire Cargo target directory.

**Run Dev** and **Run Dev Hidden** check for maintenance one minute after startup, then hourly. At most once every 24 hours, they clear only caches and archives whose entire contents have gone seven days without modification. The last successful check is recorded in `src-tauri/target/.ce-ade-cache-maintenance`. The timer stops with the dev server.

Both modes cover the main debug and release profiles and the separate Provider Gate and agent CLI test debug builds under `src-tauri/target`. If Cargo holds a build lock, Quick Clean asks you to retry and automatic maintenance waits for the next check. Linked directories are excluded. The helper builds independently with no external dependencies.

## Live Swarm test

On Windows, `node scripts/test-swarm-live.mjs --live` uses the signed-in Codex account through ce-ade's agent service and consumes provider usage. It requires the native build dependencies and Node.js with TypeScript stripping. Ordinary test runs skip it.

The test gives solo and Swarm the same two-file arithmetic request under `src-tauri/target`. It compares a correct solo draft with the full Swarm workflow through independent review, integration and a read-only lead summary. Only the expected fixture edits can receive automatic test approval. The test then reintroduces one error, runs validation, routes the diagnostic to a repair worker and checks the result again.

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

`pnpm install` in the project root also installs the small server in `mcp/`.




## Test two computers on one desktop

Use **Run Dev Pair** in Tasks. Both native windows open **Connect**. A fresh local pair compares both codes automatically. The Controller and Agent use separate settings, WebView storage, identities, daemons and Git checkouts. The ordinary debug app keeps its own profile and can stay open. The launcher shares its Vite server and native rebuilds when it is already running. Otherwise the launcher starts Vite and builds once for both windows. Rust changes restart the pair, so save edits first.

- **Run Dev Pair Manual** uses the same local relay. In the Agent window invite a Controller from **Computers**. Enter its code in the Controller window, compare the second code and approve on the Agent. Saved devices reconnect in both local modes. To test first pairing again, revoke the device on each side first.
- **Run Dev Pair Hosted** uses the normal HTTPS relay settings and manual pairing. Enter the same dedicated HTTPS origin on both sides or set `CE_ADE_PAIR_ORIGIN` before launch. Register the Agent desktop ID with the relay operator. Local pairing does not enroll a desktop with a hosted service.
- Run only one pair task at a time. The test coordinator listens on loopback port 1425. The ordinary app and hosted mode retain the HTTPS requirement. The development pair uses Node 24 and the installed Companion dependencies.

In **Connection testing**, choose **Enable test folders** on each computer to allow file transfers and Git handoffs for the generated test projects. Chat, provider permissions, applying a review and publishing remain separate choices. Try changing a file on the Controller, sending a workspace, interrupting the next block and resuming after reconnection. For a real agent turn use a fresh conversation. Provider CLIs can still use the same OS sign-ins, quotas and external configuration as the installed app.

The two repositories have a shared first commit and no remote. They persist under `src-tauri/target/dev-pair/workspaces` between runs. Treat them as disposable. Set `CE_ADE_PAIR_ROOT` to a fresh directory to start another fixture. Recheck any saved folder grants after changing locations. The Agent also uses a separate inbox for incoming workspaces.

Latency, bandwidth and loss simulate outgoing computer messages before encryption. The log retains only recent message kinds and direction. Press Escape inside the log to close it and restore focus to its heading. **Interrupt transfer** cuts the connection on the next file or Git block. **Restart** replaces only the selected test process and can discard unsaved edits. These controls leave the ordinary debug app alone.

**Dev Pair Tests** runs isolated Git and relay scenarios without opening windows. **Dev Pair UI Tests** on Windows can run alongside an open pair. It starts two hidden WebView2 clients under `src-tauri/target` with separate profiles, disposable repositories and a private loopback relay. It checks the panel in light and dark modes at two widths, uses synthetic pointer and keyboard events, and times a Git handoff, remote preview, reconnect and return. The timings describe that local run.

For a native reconnect check with no pair running, `node scripts/run-dev-pair.mjs --scenario` starts the two windows, waits for a link, disconnects the Agent, checks recovery on both sides and exits. Use two physical machines for real network, OS permission and performance checks.

## Remote computers

### Run a server without a desktop

Install ce-ade and Node.js 24 on the **Agent** (server). Sign in to your provider CLIs as the server user. The executable includes the relay host and needs its usual platform libraries. No source checkout, frontend server or inbound network port is required. The **Controller** only needs the ce-ade desktop.

On the Agent computer, open **Connect → Host workspaces on this computer**. Register the displayed public ID with your [relay operator](companion/README.md), choose the shared projects and access limits, and select **Start hosting**. Node.js 24 must be on PATH. The host runs independently of the window. **Start hosting at login** is optional. **Stop hosting** ends hosted tasks and terminals. Disable login startup separately to keep hosting off after a restart.

Select a project or workspace and grant only the access each device needs. Scan a new QR code on the phone or paste the invitation in **Projects → Add computer** on another desktop. Pairing grants access in one direction. Client drafts are stored locally as plain text on that device. Keep autonomous work outside MEGA or other synced folders. Standalone file transfer and reviewed imports are separate actions.

To run a foreground host with a separate identity, open a new terminal and run `ce-ade daemon --help`. The Windows installer adds the launcher to your user `PATH`. On macOS and Linux, put the executable on `PATH` as `ce-ade` or use its full path. The commands work from any directory. To open a folder named `daemon` in the desktop, use `ce-ade -- daemon`.

1. Run `ce-ade daemon id` once. Register this **public** ID with your relay operator. Set `CE_ADE_RELAY_ENROLLMENT` to the credential issued for that ID if the relay uses dynamic enrollment. Only the Agent needs relay registration.
2. Start the host in a terminal or service under the same OS account as your local desktop. Replace the relay origin and project folder with your own.

   ```sh
   ce-ade daemon serve --relay https://relay.example.org --project /srv/project
   ```

   Use `--project .` to share the current directory, or repeat `--project` for several folders. Remote prompts default to read-only access. Add `--edit` at startup to enable project edits with approval. Only share trusted projects and use providers you trust under that account. Provider tools can have their own permissions.
3. Once the host reports ready, run `ce-ade daemon token --project /srv/project --allow agents --allow approve` in a second terminal as the same user. Share the token privately to allow chat and approvals for this project. Without grants a token only lists workspaces. Each token works once for five minutes. Issuing another cancels the old one.
4. On the other computer choose **Connect to computer** on the welcome screen or in **Connect**, paste the token and choose **Connect to server**. Open an existing chat, or select a project and installed agent and choose **New chat**. Press Enter to send and Shift+Enter for a new line. You can read replies, answer questions, approve a permitted action once, deny it or stop the turn. The server uses its own provider credentials. Only a device with an explicit shell grant can enter arbitrary terminal commands.

The foreground host keeps the daemon available while idle. A local desktop using the same profile can still work with these chats. Closing that desktop leaves the host running. A debug build uses a different profile from the installed app. Stop the host with Ctrl+C to end remote access. The normal daemon can finish existing work and follows its usual idle timeout once the host and desktop are gone.

**Disconnect** pauses this client. **Forget** removes its saved connection. To withdraw access on the server, use `ce-ade daemon devices`, then `ce-ade daemon revoke DEVICE_ID` or `ce-ade daemon revoke all`. Revocation also cancels any unclaimed token. Keep the private `~/.ce-ade-remote` directory outside the shared projects. To run a separate host identity, pass the same `--state PATH` to every command. Pair again after changing the shared project list, edit access, profile or relay.

From a source checkout, `pnpm daemon` and `node scripts/ce-ade-daemon.mjs` still accept the same commands at the repository root. Use `--exe PATH` or `CE_ADE_BIN` to choose a different native executable.

**Workspace Host Tests** exercises private test profiles, a fake provider and a local relay. **Dev Pair UI Tests** covers the native editor, phone handoff and conflict handling in hidden Windows WebViews. For grants, host language tools and shortcuts, see the [daemon guide](frontend/src/components/Docs/docs/daemon.mdx). Follow the [device handoff checks](companion/workspace-checks.md) before relying on unattended access.

### Desktop sharing and phone pairing

For file transfers, linked workspaces and phone pairing, keep ce-ade open on both computers. In **Connect → Desktop sharing & phones**, configure the same HTTPS Companion relay on each desktop and register both desktop IDs with the relay operator. Phone pairings and sharing settings are independent.

1. On one computer choose **Computers → Pair computer**. On the other enter the nine-digit code and choose **Connect to computer**. Compare the second code on both screens before approving. Invitations expire after five minutes.
2. Expand the paired computer on **each** desktop. All six permissions start at **Deny**. A preset replaces the local permission choices. Choose an inbox outside project folders on each receiving computer. For incoming prompts also select a provider and optionally approve a project.
3. To run from A on B, enable **Send prompts** on A and **Receive prompts** on B. To see replies, also enable **Send agent text** on B and **Receive agent text** on A. Otherwise A gets only a submission receipt. **Ask every time** uses the outgoing review or an incoming approval in Connect. Unanswered requests expire after two minutes.
4. Select B in the Agent Chat toolbar. A new remote draft can copy your current prompt, text selections and file attachments. Review the actual text and file list, including any explicitly selected project files. Press Enter or **Review and send**, then confirm the destination. Switch back to **This computer** for the original local draft and session.
5. Each prompt runs as an independent temporary job with the host's configured model. Codex runs read-only. Claude may edit the isolated working copy if enabled and local settings permit it. Requests that would need interactive tool escalation are denied. The host provides the working copy, provider sign-in and security policy. Remote jobs cannot operate local chats, approvals, terminals or project MCP servers.
6. Use **Send files** or **Send folder** in Connect for standalone transfers. Attachments use the same permissions. Enable **Send files** on the sender and **Receive files** on the receiver. The default incoming limit is 500 files and 100 MiB, adjustable up to 2,000 files and 512 MiB. Files arrive in a separate folder per transfer. **Save a copy** creates a new folder. Review the files before applying them to a project.
7. For an approved project, ce-ade copies eligible files into a fresh workspace. Incoming differences take precedence there. The original project and received copies remain separate. The host can review changes and choose **Send results** for an explicit return transfer. Reverse file permissions are required.

**Privacy and recovery.** Agent text can include anything the agent can read. Receipt-only mode limits return content in ce-ade and cannot isolate provider network traffic. Review sensitive content before granting access. Remote drafts and live replies are held in memory. Recent inbox metadata and up to 4,096 submission receipts are stored on this installation. Received files and job folders remain on disk.

**Disconnect** pauses the link. Reconnect from the computer that entered the code after both computers allow the connection again. Accepted work can continue. Interrupted transfers require a fresh review. If a submission is uncertain, reconnect to check the receipt and verify with the host before sending again. **Revoke and forget** ends local authorization, aborts incomplete transfers and requests cancellation of jobs hosted for that computer. Check the host activity for the outcome. Revocation cannot recall delivered files or undo edits. Forget stale records on both sides before pairing again.

### Linked Agent workspaces

Keep a project on the Agent and review it from the Controller without publishing a branch. The two computers need compatible ce-ade versions and a common Git commit. For a repository without an origin, start with two copies of the same Git history. For a folder without Git, use **Send folder** and review the returned files separately.

1. Open **Connect → Computers → Access** on each desktop. Enable workspace status, file previews and handoffs as needed. For two-way handoffs set both file permissions to **Allow**. Choose a private inbox outside project folders on each desktop.
2. On the Agent, approve the matching local project under **Workspace**. Select repository access, leave the origin override blank and enable Git workspaces. Chat, editing, checks, commits and task branch pushes have independent controls. Only approve code execution for a trusted project.
3. Select the repository in Source Control and choose **Manage workspaces** or run **Review Agent workspace** with Ctrl+Alt+W (Command+Option+W on macOS). A paired chat also has a workspace selector. Choose **Send local work**, check the destination, unpublished commits, edits and exclusions, then **Send to Agent**. Each send creates a separate copy. A new chat can open that copy using its branch and short workspace ID.
4. Switch Explorer or Source Control between **This computer** and the Agent. Open **Review** for read-only files and staged, unstaged or committed changes. Origin reflects the last fetch. Save review notes and send them explicitly from a linked chat.
5. Choose **Bring Agent work back** to import a snapshot privately. Choose **Apply as edits** to keep local staging or choose a commit operation for clean branches. Select **Prepare review** and resolve conflicts there. To narrow an edits review, check the files and prepare it again. For a text file with multiple hunks, select the hunks you want and review the new result. **Verify integration** offers eligible local checks. Review the command before running incoming code.
6. **Approve and apply** changes the Controller checkout. A changed target requires a new comparison. Publishing is a separate action. Disconnects keep the last view marked stale. Reopen a paused handoff to resume from its recorded offset. If an outcome is uncertain, inspect the checkout before retrying.

Handoffs search the most recent 256 commits for a shared base. They require matching object formats and an eligible working copy of at most 2,000 files and 512 MiB. Per-device limits can be lower. Protected paths in new history block the transfer even if a later commit deleted them. Transfer submodules and Git LFS data separately. Review saved files for secrets before sending. Workspaces, Git objects, review copies and receipts remain on the computers.

## Mobile Chat

The [hosted companion](companion/README.md) runs independently. Open Companion to connect explicitly and share a saved chat. Local chats and App Config remain available offline.
