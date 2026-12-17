# Develop ce-ade in ce-ade

The installed app can edit this repo and run a debug window beside it. They share settings. The debug window keeps its own tabs, tasks bridge, and browser bridge under `state-dev`.

Run the agent in the installed app. The debug window is the app under test. Starting the same chat there takes that session away from this window.

## Run the debug window

Use the tasks tools to manage the debug window. Before starting anything, call `list_tasks` and `task_status` for `Run Dev` to see whether it is already running or starting. If it is running or starting, do not call `run_task` again; wait on that same run with `task_status` (use its `runId` when available and `waitSeconds: 20`) until it is ready. Read `task_log` for that run to confirm readiness: the log must say the dev profile finished. If the run exits or is cancelled, inspect its log before deciding whether to start it again. Only call `run_task` for `Run Dev` when no run is active. The task starts `pnpm tauri dev` and leaves it running. The window title is `ce-ade (dev)`.

`pnpm dev` only starts the web page. That page is not the app. The `Build` task (`pnpm build:exe`) makes the installer and does not start a debug window.

If `Run Dev` is already running, leave it running.

## See the debug window

The `ce-ade` stdio MCP server is connected in this session and is read-only. After the debug window is up:

- `app_status` — whether it is running, and how old the snapshot is
- `workspace` — roots, selection, active repo, dialogs, activity
- `ui_tree` — visible elements that have an id. Pass `idPrefix` to narrow the list
- `console` — warnings, errors, and unhandled exceptions

Do not open the Vite URL, use a browser, or run `vite preview` to check the UI. These tools do not click, type, commit, or push. If `app_status` reports `running: false` (or is not ready), first check `Run Dev` with `task_status`; if it is starting, wait for the existing run to finish booting rather than starting a duplicate. If no run is active, start `Run Dev` with `run_task`, keep checking `task_status` and `task_log` until the dev profile finished message appears, and then call `app_status`, `workspace`, `ui_tree`, and `console` in the same turn. Do not infer readiness from an empty log or a null exit code.

An agent session keeps the MCP servers it started with. Close it and start another after `.ce-ade/mcp.json` changes.

## Verify changes

After making changes (when editing is permitted):

1. Run the `TS Check` task (`pnpm ts:check`) to confirm TypeScript checks pass. Run it at most once at a time: if a check is already running, wait for that run to finish instead of starting another.
2. For UI or desktop app changes, automatically verify them in `ce-ade (dev)` using the `ce-ade` MCP tools (`app_status`, `workspace`, `ui_tree`, `console`) in the same turn—start `Run Dev` yourself via `run_task` if it is not already running rather than skipping UI verification or asking the user to start it.
