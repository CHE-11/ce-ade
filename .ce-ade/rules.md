# Develop ce-ade in ce-ade

The installed app can edit this repo and run a debug window beside it. They share settings. The debug window keeps its own tabs, tasks bridge, and browser bridge under `state-dev`.

Run the agent in the installed app. The debug window is the app under test. Starting the same chat there takes that session away from this window.

## Run the debug window

Use the tasks tools. `run_task` with the name `Run Dev` starts `pnpm tauri dev` and leaves it running. It is ready when the log says the dev profile finished. The window title is `ce-ade (dev)`.

`pnpm dev` only starts the web page. That page is not the app. The `Build` task (`pnpm build:exe`) makes the installer and does not start a debug window.

If `Run Dev` is already running, leave it running.

## See the debug window

The `ce-ade` MCP server is read-only. After the debug window is up:

- `app_status` — whether it is running, and how old the snapshot is
- `workspace` — roots, selection, active repo, dialogs, activity
- `ui_tree` — visible elements that have an id. Pass `idPrefix` to narrow the list
- `console` — warnings, errors, and unhandled exceptions

Do not open the Vite URL, use a browser, or run `vite preview` to check the UI. These tools do not click, type, commit, or push. If `app_status` says the app is not running, start `Run Dev` instead of guessing what the window shows.

An agent session keeps the MCP servers it started with. Close it and start another after `.ce-ade/mcp.json` changes.

## Verify changes

After making changes, run the `Typescript Check` task (`pnpm ts:check`) to confirm the TypeScript checks pass.
