# ce-ade development MCP

The ce-ade MCP gives a local AI client read-only information about the running debug window: the current workspace, visible UI elements, and recent console warnings and errors. It cannot operate the UI or change repositories. It is intended for development and is unavailable in release builds.

The installed app can edit this repository and launch that debug window with the **Run Dev Hidden** task. `.ce-ade/mcp.json` registers this server for the agent in the installed app, and `.ce-ade/rules/rules.mdc` tells that agent how to start the window and read it. The debug window keeps its own tabs and bridges.

## Connect

**There is no MCP URL to add.** This server uses standard input/output (stdio), so configure your MCP client to launch Node with the server script. A client that only accepts HTTP or SSE MCP URLs cannot connect to this server as it currently exists.

1. Install Node.js and pnpm, then run `pnpm install` in the repository root.
2. Reuse either running dev task. Start **Run Dev Hidden** for agent checks or **Run Dev** for interactive testing. Both use the same port and instance lock.
3. Configure your client to start `node` with the absolute path to this checkout's `desktop/mcp/dev-server.mjs`. For example, in a client using the `mcpServers` format on Windows:

   ```json
   {
     "mcpServers": {
       "ce-ade": {
         "command": "node",
         "args": ["C:/path/to/ce-ade/desktop/mcp/dev-server.mjs"]
       }
     }
   }
   ```

   Replace the example path with your checkout path. Ensure `node` is on the client's PATH. The client starts the server; do not enter the script path as a URL.
4. Enable or start **ce-ade** in the client and call `app_status` to check the connection.

The repository includes [ce-ade configuration](../../.ce-ade/mcp.json). For Cursor or VS Code, use the example above in your MCP settings. The ce-ade file launches `node` with `desktop/mcp/dev-server.mjs` relative to this checkout. In Cursor, enable **ce-ade** under Settings → MCP and reload if it is missing. In VS Code, run **MCP: List Servers** and start **ce-ade**, then enable its tools in chat. Open the repository as the workspace so the supplied paths resolve. An agent session that was already open does not see a newly added server until you close it and start another.

## Available tools

Each tool accepts an optional `profile`. Omit it for the ordinary debug window, or use `controller` and `agent` with **Run Dev Pair**. For example, call `ui_tree` with `{"profile":"controller","idPrefix":"dev-pair"}` and then repeat with `agent`. Each profile has its own token file and port. The Controller uses `ce-ade-dev-controller.json` on 1424 and the Agent uses `ce-ade-dev-agent.json` on 1423. A missing profile never falls back to a different desktop. Restart an older agent session to load the new tool schema.

- `app_status`: reports whether the debug app is reachable, its PID, title, readiness, and snapshot age.
- `workspace`: returns workspace roots, selection, active repository, dialogs, changed file names, and recent activity.
- `ui_tree`: returns visible elements with IDs, including their tag, role, text, and disabled state. Pass `idPrefix` to query the live UI before the snapshot size limit and see `inView` and `focused`.
- `screenshot` takes an exact `targetId` and returns the main WebView2 viewport as a PNG on Windows, even for hidden runs. The target must be in view before and after capture. Use `wholeWindow: true` only to inspect the entire window. It captures rendered content on demand, including visible text. Native dialogs and embedded browser webviews are separate.
- `console`: returns recent console warnings, errors, and unhandled exceptions.

## Inspect a specific control

The MCP tools are read-only. The separate `view` command navigates the debug workbench without bringing it to the foreground. For example, run this from the repository root to open Connect and reveal the remote access switch.

```sh
node desktop/mcp/dev-server.mjs view --panel connect --id connect-host-toggle
```

Use the panel key from `workspace` or pass `--tab` with the ID of an existing editor tab. Use `--open` to expand an app combobox, the Projects computer selector, project tree settings or Connect settings. The command scrolls to the requested ID and focuses it when possible. It cannot submit a form or select a menu option.

For example, with **Run Dev Pair** and the Agent's Connect tab active, inspect the open project picker.

```sh
node desktop/mcp/dev-server.mjs view --profile agent --open connect-tab-host-projects-add --id connect-tab-host-projects-add-browse
```

Use the same profile for `ui_tree` and `screenshot`. Pass the option ID as `idPrefix` and look for the exact ID with `inView: true`. Pass it as `targetId` and verify the image shows the intended state. An offscreen or covered element may still be in the layout. If a required state is unavailable, report that gap and use a relevant native test.

## How it works

The debug window publishes a snapshot to the Tauri app as the workspace or UI changes. The app serves the latest snapshot on a loopback-only HTTP bridge. It listens on port 1422 and writes the port, process ID, and a generated bearer token to `desktop/src-tauri/target/ce-ade-dev.json`. The Node MCP server reads that file and requests `http://127.0.0.1:<port>/feedback` with the token when a tool is called, then returns the relevant part of the snapshot over stdio.

That `/feedback` address is an internal JSON endpoint, **not an MCP URL**. Access requires the matching token. Configure the stdio command above. The bridge redacts values under certain secret-named keys, but workspace names, paths, visible text, and console messages can still be included in snapshots. Keep the token file private and use the server only with trusted local clients.

## Troubleshooting

- **App not running:** start or restart `pnpm tauri dev`; a production build does not start the bridge. Confirm dependencies are installed and the client can run Node.
- **Snapshot not published:** wait for the debug window to load and call `app_status` again.
- **Token rejected or bridge error:** restart the debug app so the port file and bridge token match, then retry.
- **Server missing in the client:** open the repository as the workspace, verify the configured script path, and reload or restart the client.
