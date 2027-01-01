# Optional Code Mode

For each execute or resume call, record `callMs` at the provider from dispatch through receipt of the MCP reply. Copy `workers`, `mcpMs`, `connectorMs` and `approvalMs` from the timing metadata. The overhead gate subtracts connector and approval time from the observed round trip, preserving both transport legs. Missing provider timing invalidates the sample.

Successful executor responses expose local measurements at `result._meta["ce-ade/timing"]`. Each worker sample includes launch or reuse and JS execution, excluding native dispatch. `connectorMs` covers native callbacks and approved effects. `mcpMs` is the remaining server-side wall time including the desktop bridge, excluding the worker, connector and mutation approval intervals. It excludes transport to the provider. Recovery review waits can inflate it. `bytes` counts UTF-8 result text. Capture inference IDs separately at the provider. Tool events alone cannot establish inference counts.

On Windows the launcher creates a fresh AppContainer profile with no requested capabilities, a restricted handle list and a single-process job with a 192 MiB process memory ceiling and termination on job close. The container can access resources permitted by Windows AppContainer ACLs. No project ACLs are changed. Only Windows profile and system directory environment entries are forwarded. Normal teardown attempts to delete the unique profile. An abnormal desktop exit may leave a profile behind. Other platforms still use the process and QuickJS limits alone.

The JavaScript runtime exposes connector RPC. Worker startup failures suspend Code Mode for that chat until the setting changes. A server from an earlier settings generation cannot authorize requests after a switch.

Group turns snapshot the ordered workspace roots and allow only reads. Use `await workspace.members()` and then `workspace.at(index).project` or `workspace.at(index).git`. The host checks membership, member permissions and canonical paths on dispatch. Restart the turn after a membership change.

## Recovery and validation

In Full mode, call `codemode_resume` with execution ID `list`. Pending runs belong to the original chat. An uncertain write blocks subsequent Code Mode changes to that project. Inspect the working tree, staged changes and history first. From any Full chat in the same project, request `review:<executionId>` and confirm the outcome in the native card. This acknowledges the original attempt without repeating it. Ordinary tools remain available. Reviewed records retain the original owner and reviewer for seven days. Pending workflows expire after seven days. Unresolved writes remain until explicitly reviewed.

Run `node scripts/codemode.bench.mjs` for the workload list. Supply a reference JSON path as the first argument and captured NDJSON on stdin to evaluate runs. Each reference contains the expected answer, plus final state and original HEAD for mutations. Each sample records workload, mode, cache, sample index, context, success, answer, elapsedMs, inferenceIds and calls. Each call records id, kind, bytes, worker durations and exclusive MCP overhead in milliseconds. See `scripts/codemode.bench.test.mjs` for the approval and commit evidence format. Synthetic samples test scoring only. Provider traces must come from a separately instrumented provider session.

On Windows the full library harness failed during loading with 0xc0000139. The standalone test target below exercises the worker and connectors without that loader. It does not simulate a live provider session or native approval window.

The two entry points in `agents.rs` register an additional MCP server and scope it to a live turn. The server uses the authenticated question bridge for transport. The bridge verifies the live owner. The coordinator starts a separate QuickJS process per attempt and handles connector requests in Rust. The worker receives generated code and JSON replies only. Its JS globals are restricted. The process runs under the desktop user's OS identity.

Select **Settings → Agents → Code Mode → Off** for ordinary tools. Changing the setting invalidates outstanding execution epochs. The next session configuration omits the server. Providers that cache the tool list can retain an unusable entry until they reconnect. Leave the journal in place for manual reconciliation of interrupted changes.

For source removal, remove the registration and scope in `agents.rs`, headless dispatch in `main.rs`, registry entries and module in `lib.rs`, and the Code Mode route and client in the question bridge. Remove the settings field and command, shared API, wrappers, card, selector and store defaults together. Remove this directory, the connector integration test and the direct QuickJS dependency, and regenerate the Cargo lockfile. No ordinary Git commands, session records or project MCP files need migration.

Run the standalone connector suite with `cargo test --manifest-path desktop/src-tauri/Cargo.toml --test codemode -- codemode --nocapture`. The timing samples include launching a new worker. They exclude provider and MCP costs.

For a matched provider benchmark, alternate original, Off, Read-only, Full and Full → Off in fresh sessions. Record the same revision, hardware, provider, model, reasoning, permissions, open tabs, background tasks and cache state. Separate cold starts. After two warmups collect ten samples each for finding callers of `mcp_args`, inspecting ten related files, tracing `patch_app_settings`, reviewing a fixed Git diff, approving a two-file patch and committing one staged file with unrelated changes present. Use disposable repositories for write workloads. Check answers and final trees against the same reference before comparing timings.

Record submission, first provider request, first response, tool dispatch, approval wait, tool completion and final response separately. Count actual provider inference requests and UTF-8 result bytes delivered to the model, excluding duplicate stream events. Mark missing provider traces unavailable. Compare medians and ranges, including direct single reads and rollback overhead.
