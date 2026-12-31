# Plan: Make remote coding feel local through the ce-ade relay

Open another computer's actual projects in the normal ce-ade interface. Edit files, run terminals and tasks, manage Git, and work with coding agents exactly where those projects live. Pair once and reconnect automatically.

**The ce-ade Companion relay will be the only connection method between computers.** Both computers connect outbound. No SSH, VPN, direct LAN connections, port forwarding or second checkout required.

## 1. Fix the underlying architecture

I reviewed all four Paseo documents and traced the current implementation. The biggest issue is that ce-ade already has a relay, but its remote coding features are split across different systems.

| Current implementation | Problem |
|---|---|
| `DaemonPanel.tsx` | Provides remote chats and approvals through a separate interface. |
| `remote/exchange.ts` | Handles computer jobs, permissions and file transfers. |
| `remote/workspaces.ts` | Operates on workspace copies, previews and Git handoffs. |
| `workbench-client.ts` | Normal editor saves, terminals and tasks still invoke the local backend. |
| `git-client.ts` | Normal Git operations target local repositories. |

This explains why successful pairing alone cannot deliver the experience you want. The specific failures on your two machines still need reproduction.

- [ ] Establish a single remote workspace architecture that replaces the separate desktop coding workflows.
- [ ] Reuse the existing Companion relay, encrypted transport, device identity and daemon infrastructure.
- [ ] Make the host computer authoritative for its files, running processes, Git repositories and agent sessions.
- [ ] Eliminate any possibility of silently executing a remote workspace operation locally.

## 2. Adopt Paseo's connection model

```text
Controller desktop                  Host desktop
┌────────────────────┐              ┌────────────────────┐
│ Normal ce-ade UI   │              │ Background daemon  │
│                    │              │                    │
│ Explorer           │              │ Filesystem         │
│ Editor             │              │ Git                │
│ Source Control     │              │ Terminals          │
│ Terminal           │              │ Tasks              │
│ Tasks              │              │ Coding agents      │
│ Agent Chat         │              │ Language servers   │
└─────────┬──────────┘              └─────────┬──────────┘
          │                                   │
          │       Encrypted WebSocket         │
          └──────────────┐    ┌───────────────┘
                         ▼    ▼
                ┌────────────────────┐
                │  Companion relay   │
                │  Routes traffic    │
                └────────────────────┘
```

- [ ] Create one managed background host per ce-ade profile.
- [ ] Keep the host available when the desktop window closes, provided remote hosting is enabled.
- [ ] Automatically start and supervise the host without requiring users to run daemon commands or maintain a terminal.
- [ ] Provide an optional start-at-login setting and explicit controls to stop hosting.
- [ ] Configure the existing hosted Companion relay as the default endpoint.
- [ ] Replace manual relay allowlist administration during routine setup with authenticated host enrollment.
- [ ] Keep communication between desktops exclusively on the relay, including file contents, terminal traffic and agent events.

## 3. Make pairing effortless

The intended experience follows Paseo's saved-device and invitation model.

**On the host computer**

1. Open **Connect**.
2. Enable **Allow remote access**.
3. Choose which projects to share.
4. Select **Pair another computer**.
5. Copy the invitation link.

**On the controlling computer**

1. Open **Connect → Add computer**.
2. Paste the invitation.
3. Confirm the connection.
4. Open a project.

Future connections happen automatically.

- [ ] Replace the separate Remote server and computer pairing experiences with one saved computer list.
- [ ] Support secure, single-use, expiring invitations containing the relay address and host identity.
- [ ] Persist trusted device identities so restarting either computer requires no new invitation.
- [ ] Provide clear access presets for viewing, editing and full coding access.
- [ ] Enforce permissions on the host for every operation, with explicit authorization for terminal and agent execution.
- [ ] Support immediate device revocation and invalidate affected connections.
- [ ] Preserve existing settings and phone pairings without silently expanding existing permissions.

## 4. Build the shared workspace interface

This is the most important implementation change.

The normal ce-ade interface needs to understand which computer owns a project.

- [ ] Introduce a workspace identity containing the computer ID and project ID.
- [ ] Define a versioned, typed request and event protocol in `types/git.ts`.
- [ ] Introduce local and remote implementations behind the existing workbench and Git client wrappers.
- [ ] Reuse Rust filesystem, Git, terminal and task implementations through host-side services that can run independently of a visible Tauri window.
- [ ] Resolve project paths on the host and reject access outside approved roots.
- [ ] Scope editor models, tabs, drafts, caches, terminal sessions and background events to the owning computer and project.
- [ ] Handle Windows, macOS and Linux path differences without interpreting remote paths as local paths.

The existing editor and panels should continue to be the primary interface.

## 5. Make editing and command execution work first

**This is the first functional milestone.** Additional remote features should wait until this workflow passes consistently.

- [ ] Display the host's actual directory tree in Explorer.
- [ ] Open remote files in the existing Monaco editor.
- [ ] Save with Ctrl+S directly into the host's existing checkout.
- [ ] Support creation, renaming, deletion and moving files.
- [ ] Preserve encoding, line endings, undo history and unsaved changes.
- [ ] Detect concurrent modifications and present conflicts without overwriting newer host changes.
- [ ] Synchronize filesystem changes made by the host, terminals and coding agents.
- [ ] Open a real interactive terminal on the host using its installed shell and environment.
- [ ] Stream terminal output and support input, resizing, interruption and process termination.
- [ ] Display the host's registered tasks and support running, stopping and inspecting their output.
- [ ] Display live Git status, diffs, staging, commits, branches, pulls and pushes using the host's Git configuration.

### First acceptance test

- [ ] Open a project that exists only on computer B from computer A.
- [ ] Edit and save a file from A, then verify the exact contents on B.
- [ ] Run a command from A that reads the edited file and reports B's hostname and working directory.
- [ ] Run a project task and receive its output and exit code.
- [ ] Confirm the same change appears in Source Control on both computers.
- [ ] Verify that computer A created no local checkout and executed none of the project commands.

There should be no **Send workspace**, **Bring changes back**, or **Apply changes** step in this workflow. Both computers are working against the same files.

## 6. Integrate coding agents into the normal interface

- [ ] Display the host's projects and existing conversations in the normal Projects and Agent History panels.
- [ ] Use the standard Agent Chat interface for remote sessions.
- [ ] Populate provider, model and reasoning choices from the host.
- [ ] Execute prompts using the host's installed providers, credentials, project rules, skills and authorized MCP servers.
- [ ] Support Ask, Plan and Build workflows.
- [ ] Stream messages, tool activity, file changes, questions and permission requests.
- [ ] Support stopping, resuming and continuing sessions from either authorized computer.
- [ ] Reflect agent edits immediately in the remote editor and Source Control.
- [ ] Keep agent work running when the Controller disconnects.

## 7. Make remote work responsive

Typing, scrolling and interacting with the editor should remain responsive even when the network is slow.

- [ ] Keep editor interactions local in memory and synchronize file changes asynchronously.
- [ ] Cache directory listings and recently opened files with host-side revision validation.
- [ ] Stream incremental changes instead of repeatedly downloading entire workspaces or conversations.
- [ ] Run project search, indexing, language servers, diagnostics and formatting on the host.
- [ ] Prioritize interactive requests over background indexing and large transfers.
- [ ] Implement bounded queues, chunking and backpressure within the existing relay's message limits.
- [ ] Measure file-open time, save acknowledgement, terminal responsiveness and reconnect duration under simulated network conditions.

## 8. Make disconnects recover automatically

- [ ] Automatically reconnect after network changes, sleep, relay restarts and temporary host unavailability.
- [ ] Restore project selection, open tabs, editor position, terminal sessions and agent conversations.
- [ ] Preserve unsaved edits while disconnected and reconcile them against the latest host revision.
- [ ] Add operation IDs and receipts to prevent duplicate prompts, commands, saves and Git operations.
- [ ] Resume event streams from their last acknowledged sequence and refresh state when history is unavailable.
- [ ] Distinguish relay availability, host availability, authentication and workspace readiness.
- [ ] Provide actionable connection diagnostics without exposing invitation secrets or source contents.

## 9. Simplify the user interface

Expose the computer selection alongside the existing project experience.

```text
COMPUTERS

  This computer
  ● Office Desktop
  ○ Laptop

PROJECTS — Office Desktop

  ce-ade
  Website
  Firmware
```

- [ ] Add a computer selector to the existing project navigation.
- [ ] Show which computer owns the active workspace in the status bar and terminal.
- [ ] Allow switching between local and remote projects without losing view state.
- [ ] Display a compact reconnecting indicator during interruptions.
- [ ] Move connection administration and device permissions into Connect.
- [ ] Remove redundant desktop coding controls once the replacement passes verification.
- [ ] Keep standalone file transfers and existing phone functionality independent of live remote coding.

## 10. Prove it works before retiring the existing implementation

| Scenario | Required result |
|---|---|
| Different home networks | Both computers connect through the hosted relay. |
| Controller has no project checkout | All normal coding operations work. |
| Host window closes | Background hosting remains available. |
| Controller restarts | Saved computer and workspace reconnect automatically. |
| Relay restarts | Sessions recover without re-pairing. |
| Network drops during save | No lost edits or silent overwrite. |
| Network drops during command | No duplicate execution. |
| Agent edits an open file | Editor and Git reflect the change. |
| Both computers edit the same file | Conflicts are detected and recoverable. |
| Device access is revoked | Further remote operations are rejected. |
| Identical project names on different computers | Files, drafts and results remain isolated. |

- [ ] Extend **Dev Pair Tests** and **Dev Pair UI Tests** to exercise live remote projects instead of relying on Git handoff scenarios.
- [ ] Extend the native daemon and **Hosted Companion Tests** to cover reconnects, permissions, operation receipts and streaming.
- [ ] Run **TS Check**, **Cargo Check** and relevant regression suites.
- [ ] Inspect the native debug application through ce-ade MCP, including narrow and wide layouts, light and dark themes, keyboard and pointer interactions.
- [ ] Test through **Run Dev Pair Hosted** using the actual hosted relay.
- [ ] Complete a real coding session between two physical computers on separate networks before declaring the feature ready.

## Implementation order

| Milestone | Deliverable |
|---|---|
| **1** | Reliable background host and one-time relay pairing |
| **2** | Real remote Explorer, editing, terminal, tasks and Git |
| **3** | Fully integrated remote coding agents |
| **4** | Language services, performance and reconnection |
| **5** | Simplified interface, migration and two-machine verification |

**The definition of done is opening ce-ade on a laptop, selecting an office desktop, and completing an entire coding session without needing to touch the office desktop again.**

This plan is based on the four supplied Paseo documents and the current ce-ade source. No code was changed or runtime tests executed during this planning turn.