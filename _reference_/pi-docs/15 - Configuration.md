# Configuration

Pi supports user-level and project configuration. User-level configuration lives in the agent directory, which defaults to `~/.pi/agent`. Project configuration lives in `.pi` under the working directory and loads after [project trust](6%20-%20Run%20Pi%20safely.md#understand-project-trust) is granted. The only exception is `sessionDir`, which Pi reads before resolving trust so it can locate sessions.

In interactive mode, use `/settings` to change common preferences. For other options, ask Pi to update the configuration or edit the relevant files directly. Run `/reload` after manually changing settings, keybindings, instructions, or resources.

## Agent directory

The agent directory is shown as `<agent-dir>` below. Set its location with the `PI_CODING_AGENT_DIR` environment variable or the SDK's [`agentDir`](26%20-%20SDK.md) option.

| Path                                                                                    | Responsibility                                                                                                            |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `<agent-dir>/settings.json`                                                             | User-level [settings](30%20-%20Settings%20Reference.md), including preferences, defaults, resource paths, and Pi package declarations. |
| `<agent-dir>/keybindings.json`                                                          | Custom terminal UI and application [keybindings](33%20-%20Keybindings%20Reference.md).                                                 |
| `<agent-dir>/mcp.json`                                                                  | [MCP servers](20%20-%20MCP%20Servers.md) available in every project.                                                                 |
| `<agent-dir>/models.json`                                                               | [Compatible endpoints, models, and model overrides](4%20-%20Choose%20a%20Model.md#configure-a-compatible-endpoint).                   |
| `<agent-dir>/auth.json`                                                                 | Saved API keys and OAuth credentials.                                                                                     |
| `<agent-dir>/AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, or `CLAUDE.MD` | User instructions applied across working directories.                                                                     |
| `<agent-dir>/SYSTEM.md`                                                                 | Replaces Pi’s default system prompt.                                                                                      |
| `<agent-dir>/APPEND_SYSTEM.md`                                                          | Adds instructions to Pi’s system prompt.                                                                                  |
| `<agent-dir>/extensions/`                                                               | User [extensions](21%20-%20Extensions.md).                                                                                 |
| `<agent-dir>/skills/`                                                                   | User [skills](17%20-%20Skills.md) and supporting files.                                                                    |
| `<agent-dir>/prompts/`                                                                  | User [prompt templates](16%20-%20Prompt%20Templates.md) exposed as slash commands.                                           |
| `<agent-dir>/themes/`                                                                   | User [theme](18%20-%20Customize%20Pi%20with%20themes.md) files.                                                                                    |

## Project `.pi` directory

| Path                                                                                                                   | Responsibility                                                                              |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `.pi/settings.json`                                                                                                    | Project-level [settings](30%20-%20Settings%20Reference.md), resource paths, and Pi package declarations. |
| `.pi/mcp.json`                                                                                                         | Project [MCP servers](20%20-%20MCP%20Servers.md).                                                      |
| `.pi/SYSTEM.md`                                                                                                        | Replaces the system prompt for the project.                                                 |
| `.pi/APPEND_SYSTEM.md`                                                                                                 | Adds project-specific instructions to the system prompt.                                    |
| [`.pi/extensions/`](https://github.com/earendil-works/pi/tree/f925ebc1f8d8ed718a105937e4647ceff3642ac2/.pi/extensions) | Project extensions.                                                                         |
| [`.pi/skills/`](https://github.com/earendil-works/pi/tree/f925ebc1f8d8ed718a105937e4647ceff3642ac2/.pi/skills)         | Project skills and supporting files.                                                        |
| [`.pi/prompts/`](https://github.com/earendil-works/pi/tree/f925ebc1f8d8ed718a105937e4647ceff3642ac2/.pi/prompts)       | Project prompt templates exposed as slash commands.                                         |
| `.pi/themes/`                                                                                                          | Project theme files.                                                                        |

For `SYSTEM.md` and `APPEND_SYSTEM.md`, the trusted project file takes precedence over the corresponding agent-directory file. Files with the same name are not combined.

## Context files

Context files are separate from project `.pi` configuration. Pi loads them from the agent directory, the working directory, and its parent directories. A context file applies whenever Pi runs in its directory or anywhere below it.

An `AGENTS.override.md` replaces `AGENTS.md` or `CLAUDE.md` only in the same directory. It does not suppress context files from the agent directory or other directories.

Context-file discovery does not require project trust.
