# Integrate Paseo into the ADE

## 1. Objective

Add Paseo as an optional headless orchestration backend for the existing Tauri ADE. Keep the application's existing React/TypeScript interface, file explorer, Monaco editor, Git tools, project settings, terminals and ACPX integration. Introduce a unified runtime interface so users can choose Paseo when starting a new agent.

Do not fork the Paseo desktop application. Use the official `@getpaseo/client` SDK and a separately running Paseo daemon. The daemon owns agent processes, provider-specific logic, persistent session state and Paseo orchestration.

**Scope assumption:** This plan assumes an existing Tauri + React/TypeScript ADE with ACPX support. Inspect the repository before implementing it. File paths and internal interface names below are proposals rather than descriptions of existing code.

## 2. Why integrate Paseo?

| Responsibility | Recommended owner |
| --- | --- |
| Agent spawning and provider adapters | Paseo |
| ACP transport for custom ACP providers | Paseo |
| Provider-native integrations | Paseo |
| Agent session state and history | Paseo |
| Multi-agent delegation and relationships | Paseo |
| Message dispatch and queues | Paseo |
| Provider permission requests | Paseo, presented by ADE |
| Workspace and worktree orchestration | Paseo for Paseo-owned workspaces |
| Chat rendering, composer and navigation | ADE |
| Local file explorer and code editor | ADE |
| Existing task runner and project preferences | ADE |
| Authentication and companion web application | ADE |
| Existing ACPX sessions | Existing ACPX runtime |

Paseo's native providers are not all implemented using ACP. Use its native integrations where suitable. Generic stdio ACP support allows other providers to be added without rebuilding the protocol client. Its SDK is useful even if the application never uses Paseo's own frontend.

## 3. Target architecture

```mermaid
flowchart TD
    UI[ADE React frontend] --> RT[Unified agent runtime interface]
    UI --> Tauri[Tauri native services]
    RT --> A[Existing ACPX adapter]
    RT --> P[Paseo agent runtime adapter]
    P --> SDK["@getpaseo/client"]
    SDK -->|WebSocket| D[Paseo daemon]
    Tauri -->|Install / start / status| D
    Tauri --> F[Local files / editor / Git / tasks]
    D --> C[Native provider integrations]
    D --> ACP[Generic ACP providers]
    D --> S[Persistent sessions and orchestration]
    D --> W[Paseo workspaces and worktrees]
```

### Recommended connection model

Start with the TypeScript SDK in the Tauri WebView. It uses a WebSocket implementation and is documented for browsers as well as Node 22+. Tauri/Rust should manage native installation, daemon startup, credentials and local OS services.

Use one SDK client per connected daemon per application instance, not one WebSocket per chat tab. Keep connection lifecycle outside React components.

If WebView restrictions or the threat model make direct access undesirable, host the SDK in a trusted Node sidecar and expose a deliberately narrow Tauri IPC interface. This is a transport bridge, not a new orchestration implementation. Avoid developing a Rust implementation of Paseo's wire protocol unless the public SDK proves unsuitable.

## 4. Phase 0 - Audit and proof of concept

Before editing the existing runtime:

- Locate the current ACPX service, chat store, provider registry, event types, permission modal, session persistence, project configuration, worktree service, task runner and Tauri process manager.
- Determine where the current app queues prompts and owns session lifecycle.
- Identify whether sessions are stored by local ID, provider ID or backend-specific ID.
- Verify the public SDK surface against the exact published version that will be installed. Documentation on main can be ahead of an npm release.
- Test the daemon on a native Windows development machine first. Test PowerShell, executable resolution, Git and provider authentication from the daemon process.
- Confirm which required features work on Windows and which require WSL or a different provider.
- Confirm cancellation, queue management, model changes, notifications and usage data. Do not assume every function in the Paseo desktop application is available through the public SDK.

### Install for the proof of concept

```powershell
npm install -g @getpaseo/cli
pnpm add @getpaseo/client

paseo --help
paseo daemon --help
```

Install a tested version of each package and pin the SDK in the application lockfile. Do not auto-upgrade either component independently in production without compatibility tests.

### Run an isolated local daemon

Example PowerShell commands based on the documented managed-instance CLI:

```powershell
$paseoHome = Join-Path $env:LOCALAPPDATA "CE-ADE\paseo-dev"

paseo daemon config set daemon.listen 127.0.0.1:6799 --home $paseoHome
paseo daemon config set daemon.relay.enabled false --home $paseoHome
paseo daemon start --home $paseoHome
```

This is a development instance separate from any ordinary Paseo installation. Configure an instance password via the supported auth configuration before treating it as a production endpoint. Never expose it outside loopback during this phase.

### SDK smoke test

```typescript
import { createPaseoClient } from "@getpaseo/client";

export async function smokeTest(cwd: string, providerModel: string) {
  const client = createPaseoClient({
    url: "ws://127.0.0.1:6799/ws",
  });

  await client.connect();

  try {
    const workspace = await client.workspaces.open(cwd);

    const agent = await workspace.agents.create({
      config: { provider: providerModel },
      title: "ADE integration test",
      prompt: "Inspect the project and summarize its structure without editing files.",
    });

    const result = await agent.waitForFinish();

    return {
      address: agent.address,
      workspaceId: workspace.id,
      status: result.status,
      message: result.lastMessage,
    };
  } finally {
    // Close the connection, not the daemon or the agent.
    await client.close();
  }
}
```

Select a real provider/model combination reported by this daemon. Do not hardcode a model catalog or reuse ACPX-specific provider names without translation. The smoke test uses documented SDK methods but has not been executed against the user's application.

**Exit criteria:** Connect, discover providers, create a workspace and agent, receive a result, disconnect, reconnect and resume the same agent.

## 5. Phase 1 - Daemon management

Add a daemon manager to the Tauri backend or extend the existing process manager.

Support two daemon configurations from the outset:

1. **Connect to existing** - user provides daemon URL and credentials. The ADE never stops or changes this daemon automatically.
2. **ADE-managed** - the ADE starts a dedicated local instance with its own state directory and port.

Suggested state directory on Windows: `%LOCALAPPDATA%\CE-ADE\paseo` - use the app's actual identifier rather than assuming this path is already used.

Use the official managed lifecycle commands and documented configuration precedence. Do not rely exclusively on environment overrides for managed start; they are not equivalent to foreground daemon settings.

### Startup requirements

- Detect installed CLI version and resolve its exact executable path. On Windows, account for npm/pnpm command shims and the fact that a GUI-launched process may have a different PATH than PowerShell.
- Ensure only one startup operation per configured daemon. Detect an occupied port and confirm the responding host's identity rather than adopting arbitrary processes.
- Validate that the expected daemon is ready by performing a real SDK handshake. A TCP connection or unauthenticated health check alone is insufficient.
- Surface startup progress, timeout, logs, failed provider discovery and incompatible versions.
- Keep the daemon alive across ADE window closes or app restarts unless the user explicitly requests daemon shutdown.
- Use explicit daemon ownership metadata; never kill a process simply because it is listening on a configured port.
- Separate stop current agent from stop daemon. Restarting the daemon can disrupt running provider processes even when session records persist.
- Start with external installation. In a later phase consider bundling tested runtime artifacts with the Tauri installer, platform-specific dependencies, license notices and versioned upgrade handling.

### Authentication and trust boundary

Bind the managed instance to loopback. Use supported password authentication and store secrets in a platform credential store. Do not log the password or place it in frontend localStorage, project files, URLs or command arguments.

Configure the Tauri CSP to permit only the required WebSocket destination(s). If connecting from a WebView, test origin restrictions and minimize unrelated remote content and broad native capabilities in that WebView. If remote access is introduced, use encrypted transport and host identity validation.

Paseo's provider permissions are not an OS sandbox. An agent runs with the host's permissions unless additional isolation is installed. Do not grant all agents blanket tool approval.

## 6. Phase 2 - Introduce a unified runtime abstraction

Do not replace ACPX in a single migration. Create a runtime registry containing the existing ACPX implementation and the new Paseo adapter.

Suggested layout (adapt to actual repository conventions):

```text
src/features/agents/
  runtime/
    types.ts
    registry.ts
    acpx-runtime.ts
    paseo/
      client-manager.ts
      runtime.ts
      provider-catalog.ts
      event-mapper.ts
      session-reconciler.ts
      permissions.ts
  store/
  components/
src-tauri/src/
  paseo_daemon.rs
```

### Proposed ADE-internal types

These are application contracts, not exports from the Paseo SDK. Adapt types to the existing architecture instead of introducing a competing chat store.

```typescript
export type AgentBackend = "acpx" | "paseo";

export interface AgentRef {
  backend: AgentBackend;
  hostId: string;
  agentId: string;
}

export interface StartAgentInput {
  projectId: string;
  cwd: string;
  providerModel: string;
  prompt: string;
  title?: string;
  parent?: AgentRef;
}

export interface AgentRuntime {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  createAgent(input: StartAgentInput): Promise<AgentRef>;
  sendPrompt(ref: AgentRef, text: string): Promise<void>;
  listAgents(): Promise<AgentSummary[]>;
  getCapabilities(ref: AgentRef): Promise<RuntimeCapabilities>;
  subscribe(ref: AgentRef, listener: (event: AgentEvent) => void): () => void;
  respondToPermission(
    ref: AgentRef,
    requestId: string,
    decision: PermissionDecision
  ): Promise<void>;
  // Add cancellation/archive/model/queue APIs as verified per backend.
}
```

Implement AgentSummary, RuntimeCapabilities, AgentEvent and PermissionDecision using the current application's types. Include explicit capabilities instead of assuming both backends are interchangeable.

Persist the chosen backend on each agent. The composite identity must include the backend, daemon/host ID and agent ID. Never route an existing ACPX chat to Paseo just because the default backend changed.

### Provider discovery

Use the public provider catalog:
- `client.providers.listAvailable()`
- `client.providers.listModels(provider, options)`
- `client.providers.listModes(provider, options)`
- `client.providers.listFeatures(draftConfig)`
- `client.providers.diagnostic(provider)`

Populate the existing provider/model picker, display availability and authentication problems and render provider-dependent settings. Prefer the daemon's reported runtime capabilities to a static compatibility matrix.

Persist the actual selected provider/model separately from the runtime backend. Paseo is the runtime, not a single AI provider.

## 7. Phase 3 - Chat, history, permissions and recovery

### Map public SDK operations

| ADE action | Paseo API |
| --- | --- |
| Find or reopen project folder | `client.workspaces.open(cwd)` |
| Explicit isolated workspace | `client.workspaces.create(options)` |
| Start chat in workspace | `workspace.agents.create(options)` |
| Find existing agent | `client.agents.ref(id)` then `agent.refresh()` |
| Send prompt | `agent.send(text)` |
| Automation that waits for result | `agent.run(text)` or `agent.waitForFinish()` |
| List sessions | `client.agents.list(options)` |
| Subscribe to directory updates | Owned list observation via `list({ subscribe: {} })` |
| Get history | `agent.timeline.refetch(options)` |
| Stream live messages | `agent.timeline.subscribe(handler)` |
| Read slash commands | `agent.commands()` |
| Answer permission | `agent.respondToPermission(options)` |
| Archive an agent | `agent.archive()` |
| Cancel current turn | Verify the pinned SDK; the documented CLI also offers `paseo stop <id>` |

Use `send()` for interactive chat. Its resolution means the daemon admitted the prompt, not that the model completed it. Do not block the composer on `waitForFinish()`. A turn outcome such as permission required or timeout is not equivalent to a network error.

### Example existing-chat send

```typescript
const agent = client.agents.ref(persistedAgentId);
await agent.refresh();
await agent.send("Continue with the next implementation step.");
```

### Event processing

Map the Paseo timeline and agent snapshots to the ADE's existing normalized event model:

- User and assistant messages
- Incremental assistant text
- Reasoning when the provider exposes it
- Tool requests, output and completion
- Agent status, active turn and errors
- Permission requests and outcomes
- Parent/child relationships
- Token usage, cost and context usage where reported

Do not synthesize usage costs or reasoning when a provider does not report them. Cost tracking should distinguish reported cost, estimated API cost and unknown subscription cost.

The timeline is not guaranteed to replay missed events automatically. Establish a live subscription, await its readiness, buffer concurrent events, fetch the latest authoritative page and reconcile the buffer. Use the returned epoch, cursor and entry ordering semantics from the pinned SDK. Deduplicate previously observed events.

When a subscription is restored after reconnect, fetch the missing history and authoritative agent state. Handle timeline replacement/permanent epoch changes and rewinds instead of assuming an append-only stream. Release subscriptions when they are no longer needed. Add pagination for older messages rather than loading all history.

Agent directory observations should also be released when no longer needed. Use a shared catalog observation to discover agents started by Paseo itself or by other agents.

The ADE may cache read projections to render quickly, but Paseo must remain authoritative for Paseo-owned sessions. Do not create a second autonomous queue or resend an ambiguous network failure automatically. Use a documented idempotency feature where available; otherwise reconcile the state or ask before replaying a prompt.

### Permissions

Create one consistent approval UI across both backends while preserving backend-specific request data.

```typescript
const agent = client.agents.ref(agentId);

await agent.respondToPermission({
  requestId,
  response: { behavior: "allow" },
});
```

For denial, use the supported deny response and optional reason. Preserve richer provider-specific questions and response options when supported by the SDK. Disable a pending request when resolved elsewhere, including from a companion client.

Test permission expiry, duplicate answers, connection loss during approval, and waiting agents. Distinguish initial runtime configuration from per-tool approval. Never assume denying a tool necessarily terminates an entire agent.

### Chat controls and API gaps

Verify cancel, steer, queue cancellation, retry, resume, model changes, attachments and archive differences against the installed package. If a required operation is missing from the public SDK, isolate an official CLI fallback behind the adapter with explicit home and validated agent identity. For a remote daemon, a local CLI fallback is not automatically safe or available - use a supported remote command path or disable the feature.

Do not import `@getpaseo/client/internal/*` or copy private WebSocket message types into the ADE. Prefer an upstream feature request or narrowly scoped integration when the public API is incomplete.

## 8. Phase 4 - Multi-provider orchestration

Paseo's orchestration documentation supports agents delegating to other configured providers, sending messages to one another, using parent-child relationships and monitoring work. Enable and test the Paseo orchestration tools/skills on the host as supported; availability and MCP access can vary by provider.

A user should be able to choose a parent agent and allow it to create worker agents using different providers. The ADE can also create workers itself.

```typescript
const workspace = await client.workspaces.open(cwd);

const lead = await workspace.agents.create({
  config: { provider: leadProviderModel },
  title: "Implementation lead",
});

const reviewer = await workspace.agents.create({
  config: { provider: reviewProviderModel },
  parent: lead,
  title: "Independent reviewer",
  prompt: "Review the proposed changes. Do not modify files.",
});

await lead.send("Coordinate the implementation and review.");
```

Provider-model variables must come from actual discovery. This example records a parent relationship; it does not by itself grant the parent access to every worker's conversation or instruct it to delegate. Confirm orchestration tools and communication are actually available in the session.

### ADE orchestration interface

- Parent/child agent tree or graph.
- Active provider and model per agent.
- Running, queued, waiting for approval, completed and failed states.
- Child completion and permission notifications.
- Agent-to-agent messages represented without rendering them as human-authored prompts.
- Configurable concurrency and budgets at the ADE layer where required.

Parent/child metadata is not a full workflow dependency graph. For application-specific workflows with mandatory stages, approval gates, hard budgets or durable cross-backend scheduling, add a small workflow coordinator above the runtimes. Use Paseo for execution and agent communication, not another provider process manager.

ACPX sessions outside Paseo cannot automatically become Paseo-managed workers. Cross-backend communication requires an ADE-owned bridge. Prefer implementing complete new orchestration runs entirely in Paseo first.

## 9. Phase 5 - Register custom ACP providers

Use a dedicated Paseo instance's `config.json` to add providers that implement stdio ACP but do not have a satisfactory native Paseo provider.

Illustrative configuration:

```json
{
  "agents": {
    "providers": {
      "custom-agent": {
        "extends": "acp",
        "label": "Custom ACP Agent",
        "command": ["C:\\path\\to\\agent.exe", "acp"]
      }
    }
  }
}
```

Replace the executable and argument list with the provider's actual ACP invocation. Avoid shell strings; pass exact argument arrays. Use the existing provider authentication where appropriate rather than duplicating credentials. Merge only ADE-managed entries into the daemon configuration and preserve user settings. Confirm whether changes require a daemon restart for the selected version.

For a FreeHand or other WSL-hosted ACP agent, the daemon and agent must agree on the filesystem namespace and working directory. Prefer running the daemon and corresponding providers together in WSL if needed. Do not blindly use a Windows path with an agent running in Linux. Test file access, permissions, MCP support, terminal capabilities and provider discovery.

The generic adapter supports provider-specific capability configuration. Disable unsupported capabilities only when necessary and test the consequences rather than globally disabling file or terminal operations.

## 10. Phase 6 - Files, tasks, worktrees and Git

### File explorer and Monaco editor

Keep existing Tauri filesystem APIs for local projects. Paseo is the agent runtime, not the replacement for the editor. Use the daemon-provided workspace directory as the source of truth for where the agent is actually working.

File watchers should monitor that directory, debounce changes and avoid overwriting unsaved Monaco buffers. For external modifications, show a reload/diff choice. Ensure file trees, terminals, Git and diagnostics point at the current workspace and not always the repository's main checkout.

For remote hosts, Tauri's local filesystem will not read the remote workspace. Evaluate a separate authorized remote filesystem bridge or suitable public Paseo API rather than assuming its SDK exposes all file operations.

### Worktrees

Choose one owner for each worktree:

- For Paseo-owned worktrees, create them with `client.workspaces.create({ source: { kind: "worktree", cwd, action: "branch-off", refName, branchName } })` and read the returned directory.
- For worktrees already managed by the ADE, open that directory as a directory-backed Paseo workspace instead of asking Paseo to create another worktree.

Never let both systems independently delete a worktree. Before archive/cleanup, check active agents, terminals, uncommitted changes and ownership. Default parallel write-capable workers to separate worktrees where practical.

### Project tasks

Keep the current tasks.json-like project task configuration and task runner because these functions are independent of ACP. A project task can run a dev server, tests, type-checking, build or lint command. Use the actual workspace directory and preserve the existing environment injection strategy (including any Doppler integration).

For tasks that need to survive desktop disconnection or be opened by another client, evaluate Paseo-owned workspace terminals. The documented SDK supports `client.terminals.create({ workspaceId, cwd, command, args })`, listing, writing, capture and killing supported terminals. Verify streaming and exit-status functionality before replacing a task runner. Terminal capture is not a structured task completion event.

Provide a separate "Send to agent" task type for prompting an assistant. Never convert an ordinary shell command into an agent prompt unless chosen explicitly.

## 11. Phase 7 - Companion web app

Do not expose a privileged daemon's WebSocket directly to the Internet.

Suggested future architecture:

```mermaid
flowchart LR
    Phone[Authenticated companion web app] --> API[Existing app service]
    API <-->|Authenticated outbound host connection| Bridge[Local host bridge]
    Bridge --> Runtime[Runtime registry / SDK]
    Runtime --> Paseo[Paseo daemon]
    Desktop[ADE desktop] --> Runtime
```

Route session commands to the correct host and runtime. Apply the application's existing authentication and per-device/project authorization before forwarding commands. The local bridge should maintain an outbound encrypted connection, so no incoming port needs to be opened at the host.

For Paseo sessions, the daemon is the authority. Both web and desktop should reference the same external agent identity and receive the same updates. Store only the session association, notification ledger, user preferences and any limited necessary cached projections in the companion application.

If the daemon stays active after desktop exit, a background bridge must also remain active for custom mobile notifications and commands. Alternatively evaluate Paseo's existing mobile and encrypted relay as a temporary complementary client or supported SDK remote transport. It is not required to integrate the third-party relay.

Important notifications:
- Agent completes or fails.
- Permission required or interactive question.
- Host disconnects.
- Worker result is ready.

Deduplicate notifications by host, agent, turn and event identity. Revalidate outstanding approval requests on reconnect. Do not mirror provider credentials or stream the entire local filesystem into the cloud.

## 12. Data persistence and migration

Store an ADE-level mapping using existing storage technology rather than introducing another database unnecessarily:

| Field | Purpose |
| --- | --- |
| localAgentId | ADE identity |
| backend | acpx or paseo |
| hostId | Stable external daemon/host identity |
| externalAgentId | ID assigned by that runtime |
| externalWorkspaceId | Optional runtime workspace identity |
| projectId | Existing ADE project association |
| workspaceDirectory | Actual directory on the owning host |
| providerModel | Selected provider/model |
| createdAt / lastObservedAt | Local metadata |

Add a uniqueness constraint on backend + hostId + externalAgentId. Treat a cached directory as a projection, not authority.

Backfill existing sessions with backend = acpx and their current host scope. Make the migration additive and reversible. New sessions can select Paseo with a feature flag. Do not attempt to import or resume an ACPX provider session with Paseo unless an explicit provider-specific import path is documented and tested. If users want to continue an old task, offer a new Paseo session with a user-approved summary or transcript.

Never directly read or modify Paseo's private database schema. Preserve its state directory when upgrading; use a documented backup procedure or a quiesced copy before migrations. Uninstalling the ADE should not delete user-owned daemon data without consent.

## 13. Acceptance tests

### Connectivity
- [ ] Native Windows daemon starts with a correct executable path and settings.
- [ ] Existing external daemon can be connected without taking ownership.
- [ ] A port collision or unauthorized endpoint fails safely.
- [ ] Desktop reload reconnects; agent process and history are preserved when the daemon stays alive.
- [ ] Daemon shutdown/restart leads to accurate recovery status rather than a false running indicator.

### Chat and permissions
- [ ] At least two native providers and one custom ACP provider are genuinely tested.
- [ ] Streaming, history pagination, permission decisions, failures, cancellation and follow-ups work.
- [ ] Disconnect/reconnect during streaming produces no duplicate text or lost turns.
- [ ] Timeline rewind/replacement and duplicate events are handled.
- [ ] Multiple simultaneous chats do not overwrite one another.
- [ ] Unknown prompt delivery status does not trigger accidental duplicate execution.
- [ ] Pending approval resolved on another client disappears locally.

### Multi-agent and workspace
- [ ] Two providers run concurrently; parent and worker identities appear in the UI.
- [ ] An agent can delegate to another provider using supported orchestration tools.
- [ ] Parent/worker communication and completion behavior are verified.
- [ ] Separate worktrees keep concurrent edits isolated.
- [ ] File explorer, editor, projects, tasks and terminals follow the actual checkout.
- [ ] ACPX agents remain functional and visible after adding Paseo.

### Delivery
- [ ] No private SDK imports.
- [ ] Versions pinned; package compatibility checked.
- [ ] No secrets in logs, persisted frontend state or repo configuration.
- [ ] Existing ACPX sessions are not silently migrated.
- [ ] Upgrade, rollback and daemon ownership behavior documented.

## 14. Implementation sequence and estimates

Rough planning estimates for one experienced developer familiar with the ADE. These are not commitments and depend heavily on the existing chat event model, the pinned SDK release and Windows compatibility.

| Milestone | Estimated focused effort |
| --- | --- |
| Repository audit and runnable proof of concept | 0.5-1 day |
| Daemon startup, configuration and provider discovery | 1-3 days |
| Runtime adapter, chat and event normalization | 2-5 days |
| Permissions, reconnect, history and cancellation | 2-5 days |
| Workspaces, multi-agent UI and integration tests | 2-5 days |
| Production packaging, update and recovery hardening | 2-5 days |
| Companion integration | Separate project |

Implement the external-daemon proof of concept first. In the initial release prefer the existing provider picker, chat UI and project structure. Do not build a new task runner or editor merely to accommodate Paseo.

Promote Paseo to the default backend only after it passes the acceptance tests for the user's actual provider mix. ACPX remains an option and rollback path.

## 15. License and versioning

Paseo's main repository currently lists Apache-2.0 for the project's own code subject to third-party licenses. Earlier releases may use a different license. Review the exact released SDK, CLI, bundled daemon and dependencies before redistribution. Retain required license/notice information. Verify whether any version-specific distribution conditions apply.

This plan is based on publicly documented capabilities and the existing ADE architecture as described in conversation. It does not claim the selected npm release, the user's Windows setup or the local codebase has been tested. The implementation agent should verify SDK methods and types against installed package declarations before writing production code.

## 16. Official references

- SDK overview: https://github.com/getpaseo/paseo/blob/main/public-docs/sdk/index.md
- SDK quickstart: https://github.com/getpaseo/paseo/blob/main/public-docs/sdk/quickstart.md
- SDK API reference: https://github.com/getpaseo/paseo/blob/main/public-docs/sdk/reference.md
- SDK package: https://github.com/getpaseo/paseo/tree/main/packages/client
- Workspaces: https://github.com/getpaseo/paseo/blob/main/public-docs/sdk/workspaces.md
- CLI: https://github.com/getpaseo/paseo/blob/main/public-docs/cli.md
- Configuration: https://github.com/getpaseo/paseo/blob/main/public-docs/configuration.md
- Orchestration: https://github.com/getpaseo/paseo/blob/main/public-docs/orchestration.md
- Orchestration skills: https://github.com/getpaseo/paseo/blob/main/public-docs/skills.md
- Custom providers: https://github.com/getpaseo/paseo/blob/main/docs/custom-providers.md
- Provider architecture: https://github.com/getpaseo/paseo/blob/main/docs/providers.md
- Agent lifecycle: https://github.com/getpaseo/paseo/blob/main/docs/agent-lifecycle.md
- Security: https://github.com/getpaseo/paseo/blob/main/SECURITY.md
- License: https://github.com/getpaseo/paseo/blob/main/LICENSE
