# ce-ade

ce-ade is a desktop editor built around coding agents. You add the folders you work in as projects, open one, and get a quiet editor, a fast file index, terminals, Source Control, and an agent panel in the same window. Agents run through [acpx](https://acpx.sh), so Codex, Claude, Gemini, Copilot, Cursor, and any other ACP agent work the same way.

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

AI Chat is a separate side panel. It sends the conversation, and any files or selection you attach, to a gateway over HTTP and streams the reply. It can read what you attach and it does not change files. The default gateway is Vercel AI Gateway. OpenRouter, Cloudflare AI Gateway, Requesty, and LiteLLM are options in **Settings → AI Chat**. Keys stay in the operating system's credential manager. Conversation history follows App Config. AI Chat does not use acpx.

The agent panel sends prompts to an ACP agent through the `acpx` CLI. Each project gets its own named session per agent, so a conversation picks up where you left it. Replies, thinking, plans, and tool calls stream into the transcript as they happen. Files an agent changes are marked in the explorer and open as a diff.

Type `@` in the composer to attach a file, or press `Ctrl+L` to add the current selection. The chips under the composer pick the agent, model, and mode, and set how permissions are handled:

- **Approve reads** lets the agent read files and asks for anything else.
- **Approve all** allows every tool call.
- **Deny all** blocks tool calls.
- **Policy** uses a JSON permission policy from **Settings → Agents**.

ce-ade needs `acpx` on your PATH, or Node.js so it can run `npx acpx@latest`. Install it with `npm i -g acpx@latest`. Agent sign-in stays with each agent's own CLI.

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
| `skills/` | Shared skills |
| `plugins/` | Installed packages and portable plugin preferences |
| `ai/` | Conversations, deletion records and saved agent transcripts |
| `ai/chat-mode-ai-chats/` | Chat Mode projects, files and conversations |

On Windows the default is `%LOCALAPPDATA%\ce-ade\config`. Workspace state, temporary plans and local profiles use sibling folders `state`, `temp` and `local`. Debug builds use a separate `%LOCALAPPDATA%\ce-ade-dev` folder with their own `config` and `state-dev` folders. Credentials and plugin execution approvals stay on each machine.

To share settings with MEGA, select an empty synced folder on the first computer. Wait for it to finish syncing before selecting that same folder on the second computer. Keep access private. Conversations can include source code and sensitive messages. Review plugins before enabling them on another computer. Use **Locate folder** to link local project paths.

ce-ade copies older history and plugin files when safe and leaves originals in place. For conflicts, review the paths under **Settings → App** and choose which version to keep. You can keep both versions of a chat. If storage is unavailable, reconnect it and choose **Retry migration**. Open chat history again to recover queued replies. Keep the `ai/deleted` folder to prevent deleted conversations from reappearing.

**Settings → App → App Config → Automatically save chats in App Config** controls Agent Chat, the AI Chat sidebar and Chat Mode on this computer. When off, new messages stay local. Copies already in App Config remain there. When enabling autosave, choose **Keep history local (recommended)** to sync only brand-new conversations. Replies in older conversations stay local too.

**Move all history** transfers local sidebar and Chat Mode conversations for this App Config and copies visible messages from enabled agents as you open each project. Folder sync can share these messages with other computers. Received agent chats appear in Projects and Agent history. **Continue on this machine** creates a new local draft for review. Live provider sessions and permissions stay on the original machine. **Summarize into a new draft** asks the chat’s agent to generate an unsent handoff of up to 3,000 characters. Set the source limit in **Settings → App → App Config** (default 16,000 characters, maximum 48,000).

## Run it

- `pnpm install` in the project root installs dependencies.
- `pnpm tauri dev` runs the app in development mode.
- `pnpm build:exe` builds the Windows installer.
- `pnpm build:app` builds the macOS app.
- `pnpm build:linux` builds the Linux app.

## Live Swarm test

On Windows, `node scripts/test-swarm-live.mjs --live` uses the signed-in Codex account through `acpx` and consumes provider usage. It requires the native build dependencies and Node.js with TypeScript stripping. Ordinary test runs skip it.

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

### Cursor

This repo includes [`.cursor/mcp.json`](.cursor/mcp.json), which registers a server named `ce-ade`. Open **Cursor Settings**, go to **MCP**, and enable **ce-ade**. If the server is not listed, reload the window. It stays disconnected until the debug app is running.

### VS Code

VS Code reads [`.vscode/mcp.json`](.vscode/mcp.json), which registers the same `ce-ade` server. Open the Command Palette, run **MCP: List Servers**, and start **ce-ade**.

## Mobile Chat

Use the **Run Dev with Companion** task from the desktop project. Check for an existing dev run first. The launcher will reveal a running window without changing its compiled features. If that window lacks companion support, end that run before starting the companion task. The ordinary desktop build remains available without the feature.

The Windows companion build uses `companion/` in the desktop repository and its own pnpm lockfile by default. Set `CE_ADE_COMPANION_DIR` to the absolute mobile checkout path for a different layout. Install Node.js and the project's pinned pnpm before compiling. Cargo invokes the frozen mobile installation and static build on input changes. It embeds the verified export and inventory in the executable. The desktop checks and installs assets when opening Companion settings or enabling the service. Disable chat before using **Advanced → Repair website**. Rebuild the desktop to pick up a new export. The installed app serves files directly without Node.js.

1. Sign in to the same private Tailscale network on Windows and iPhone. Restrict HTTPS access to your approved devices, enable MagicDNS and HTTPS, and inspect `tailscale serve status` before assigning a route. Keep Funnel off.
2. In **Settings → Application → Companion**, verify the detected private hostname, select only projects you intend to share, then enable mobile chat. Changing the checklist disconnects the current session. Enable again to apply the selection. Keep this desktop window open while using the phone. The service starts disabled after restart.
3. For a dedicated HTTPS origin, use `tailscale serve --bg http://127.0.0.1:41731` and verify the displayed origin matches the desktop exactly. Do not overwrite another application's route.
4. Show the QR code and open the private URL on the iPhone. In Safari choose **Share → Add to Home Screen**, then open that installation. Use **Register security key** on the desktop and enter its single-use code on the phone within two minutes. Repeat with a separate backup YubiKey. The QR contains only the URL.
5. Use the drawer to choose a project or search conversations. The plus button creates a chat. Persistent permission decisions require a fresh security key assertion. Check the live chat before repeating an uncertain operation.
6. For optional push, set `CE_ADE_PUSH_CONTACT` to a valid `mailto:` address before launching CE-ADE. In the installed web app open **Conversations → Desktops and notifications**, choose events and grant permission. Test delivery from the desktop. Notifications use the desktop sender and Apple Web Push.

**Recovery.** Use **Revoke access** to disconnect a lost phone and retire its subscription. Remove a missing key and register a replacement locally. If both keys are lost, use **Local recovery** and confirm the exact origin. Enroll both keys again after changing the desktop hostname. Revoke before disabling the service and remove only its dedicated mapping in Tailscale Serve.

**Troubleshooting.** If the service cannot start, check that port 41731 is free and Tailscale is signed in. If trust metadata is unavailable, check the clock and network and use **Advanced → Refresh metadata** after any rate limit clears. Only signed, current metadata with supported attestation can authorize enrollment. When iPhone enrollment fails, verify the key model and Safari attestation support. Keep mobile access off until both keys and recovery have been tested.
