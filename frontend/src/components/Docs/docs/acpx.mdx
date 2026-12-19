---
title: ACPX configuration
order: 4
---

# ACPX configuration

ce-ade runs agents through the `acpx` CLI. acpx keeps its own settings in `~/.acpx/config.json`. On Windows that file is `%USERPROFILE%\.acpx\config.json`. Session records live beside it in `~/.acpx/sessions/`.

## Open the configuration

In **Settings → Agents**, the **acpx** box has a link named `~/.acpx/config.json`. Click it to open that file in the default editor. If the file does not exist yet, ce-ade creates an empty JSON object first.

You can also create and open it from a terminal.

Windows:

```powershell
acpx config init
notepad "$env:USERPROFILE\.acpx\config.json"
```

macOS and Linux:

```bash
acpx config init
${EDITOR:-nano} "$HOME/.acpx/config.json"
```

`acpx config init` writes the file when it is missing and leaves an existing file in place. Edit the JSON, save it, then start a new agent chat so acpx reads the change.

## What the file is for

acpx ships with a built-in command for each agent name. A named entry under `agents` replaces that command. On Windows the entry needs a structured `argv` list, because a command line string is not a reliable launcher there.

```json
{
  "agents": {
    "cursor": {
      "argv": ["agent", "acp"]
    }
  }
}
```

The key is the acpx agent name. Cursor is `cursor`, which is the name in `acpx cursor`. The first `argv` value is the program to start, and the rest are its arguments.

## Cursor

The installed acpx still starts Cursor with `cursor-agent acp`. The current Cursor CLI is `agent acp`. ce-ade writes a `cursor` entry that runs the Cursor CLI it found, with `acp`, so `acpx cursor` starts that program even when `agent` is missing from PATH or another program uses that name.

A `cursor` entry you wrote yourself, with a full path, is left alone. A bare `cursor-agent acp` or `agent acp` entry is replaced with the located CLI path. To point Cursor at a specific install, set `agents.cursor.argv` to that program and `acp`.

## Other entries ce-ade writes

On startup, and when you save agent settings, ce-ade updates `~/.acpx/config.json` and keeps every other key:

- Custom agents from **Settings → Agents** are saved as `agents.<name>.argv`.
- OpenCode is pointed at the installed `opencode` CLI with `acp`, because acpx's own profile downloads a separate copy with `npx opencode-ai`.
- Antigravity is pointed at `agy acp` when Google's separate `agy_acp_server` runtime is not on PATH.
- Cursor is pointed at the installed Cursor CLI with `acp`, as described above.

`_ceAdeManagedAgents` lists the names ce-ade wrote. Removing a custom agent, or a managed launcher that no longer applies, removes that entry on the next save. An entry you added yourself stays until you delete it.

## After you edit

Save the file, then start a new chat for that agent. An already running session keeps the command it started with. If a launch fails, the agent log shows the command acpx tried to run.

## FreeHand on WSL2

Each distribution has its own Linux `~/.acpx/config.json` and `~/.acpx/sessions/`. Verify and save registers FreeHand there and stores machine-specific paths in `%USERPROFILE%\.ce-ade\freehand-wsl.json`. Check the Linux file for invalid JSON or a conflicting FreeHand command if registration fails. Keep unrelated agent entries intact.

Reopen chats with the same distribution and mounted project. Provider and model defaults apply to new sessions. FreeHand Bash runs without ACP approval, including on Windows mounts. Windows MCP commands are unavailable in these sessions.

Stop active turns before disconnecting. Disconnect removes the local connection and preserves Linux credentials, ACPX configuration and history. Reconnect the same distribution to access the records.
