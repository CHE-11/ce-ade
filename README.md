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

AI Chat is a separate side panel. It sends the conversation, and any files or selection you attach, to a gateway over HTTP and streams the reply. It can read what you attach and it does not change files. The default gateway is Vercel AI Gateway. OpenRouter, Cloudflare AI Gateway, Requesty, and LiteLLM are options in **Settings → AI Chat**. Keys stay in the operating system's credential manager. Conversations are saved in the settings folder, so a shared settings folder keeps them with the rest of your setup. AI Chat does not use acpx.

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

Settings live in `~/.ce-ade/ce-ade.json`. The theme stylesheet `ce-ade.css` sits beside it, and per-machine state such as open tabs and layout goes in `~/.ce-ade/state/`. Choose another folder in **Settings → App** to share the file, for example on a network drive. AI Chat keys are kept in the operating system's credential manager, and AI Chat conversations are saved in that settings folder.

## Run it

- `pnpm install` in the project root installs dependencies.
- `pnpm tauri dev` runs the app in development mode.
- `pnpm build:exe` builds the Windows installer.
- `pnpm build:app` builds the macOS app.
- `pnpm build:linux` builds the Linux app.

## MCP

The debug build can show what is on screen: the workspace, the visible elements, and recent console errors. It is read-only and does not click, commit, or push. Start it with `pnpm tauri dev` (the **Run Dev** task). `pnpm dev` only starts the web page, and that page is not the app.

Open this repo in the installed app and run **Run Dev**. The agent there gets the same tools from `.ce-ade/mcp.json`, and the project rules tell it to use them. The debug window keeps its own tabs and bridges, so it can run beside the installed app.

`pnpm install` in the project root also installs the small server in `mcp/`.

### Cursor

This repo includes [`.cursor/mcp.json`](.cursor/mcp.json), which registers a server named `ce-ade`. Open **Cursor Settings**, go to **MCP**, and enable **ce-ade**. If the server is not listed, reload the window. It stays disconnected until the debug app is running.

### VS Code

VS Code reads [`.vscode/mcp.json`](.vscode/mcp.json), which registers the same `ce-ade` server. Open the Command Palette, run **MCP: List Servers**, and start **ce-ade**.
