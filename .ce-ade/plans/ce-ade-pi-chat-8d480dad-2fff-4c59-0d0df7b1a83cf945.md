---
schema: ce-ade-plan/v1
agent: pi
sessionId: chat-8d480dad-2fff-4c59-95b5-2018d533fea5
turnId: plan-d4018985-e872-4d78-883c-1a3b4b7ebb47
status: active
createdAt: 2027-01-02T03:18:50.089Z
updatedAt: 2027-01-02T03:18:51.484Z
---
# Plan

# Plan: Orchestrator — parallel agents with a shared goal

Introduce **Orchestrator**, a persistent type of agent chat that breaks down a request into independent tasks, launches subagents in parallel, monitors their progress, reviews their work, integrates their changes, and delivers a verified result.

The user works primarily with the Orchestrator while retaining visibility into every subagent's conversation and progress.

## 1. Product design

An Orchestrator should feel like a senior engineer managing a team of engineers. The user describes the desired outcome rather than manually configuring a team, assigning files, or coordinating agents.

### Example workflow

The user creates an Orchestrator and sends:

> Add a notification center with persistent notifications, a settings page, and unread indicators.

The Orchestrator investigates the codebase, identifies dependencies, and creates assignments automatically.

```text
Projects
 └─ ce-ade
     ├─ Existing agent chat
     ├─ Existing agent chat
     └─ ▾ Notification center              3/5
          ├─ ✓ Design notification schema
          ├─ ● Implement Rust backend
          ├─ ● Build notification UI
          ├─ ● Create notification settings
          └─ ○ Integration and testing
```

The schema agent finishes first. The backend, UI, and settings agents then run concurrently. The integration agent waits until its prerequisites finish.

The Orchestrator reviews the results, requests corrections where necessary, runs verification, and automatically integrates successful changes.

The user receives one consolidated response explaining what changed, what was verified, and anything that remains unresolved.

### Confirmed behavior

| Decision | Behavior |
|---|---|
| Execution | Autonomous delegation and follow-up assignments |
| Parent model | User-selected harness, model, and thinking level |
| Child models | Any available model through the parent's harness |
| Child thinking | Independently selected per assignment |
| Permissions | Full Access only |
| Work mode | Agent only |
| File isolation | Separate Git worktrees |
| Integration | Automatic when checks pass and no conflicts exist |
| Dirty checkout | Start from committed HEAD; exclude local edits and defer integration |
| Child interaction | View, answer questions, approve, stop, and retry |
| New instructions | Sent through the Orchestrator |
| Authorization | Confirm Full Access before the first run, without changing ordinary chats |

For example, a Pi Orchestrator can delegate to any model available through Pi, including models from different underlying providers.

## 2. Architecture

**Build Orchestrator as a new chat type, not another composer work mode and not a replacement for Swarm.**

ce-ade already contains much of the infrastructure needed:

| Existing infrastructure | Reuse |
|---|---|
| `agents/chats.rs` | Persistent chat records and transcripts |
| `agents/remote.rs` | Daemon-backed agent execution |
| `agents/swarm/` | Task dependencies, worktrees, integration, verification |
| `agents/runaway.rs` | Background coordination and checkpoint patterns |
| `agents/checkout.rs` | Concurrent checkout management |
| `lib/agent-models.ts` | Model availability and thinking capabilities |
| `lib/stores/agents.ts` | Streaming, chat state, questions, approvals |
| `ProjectsPanel.tsx` | Project hierarchy, activity, and chat navigation |

The important distinction is that existing Swarm workers use temporary, unattended conversations. Orchestrator subagents need to be **real, persistent, independently viewable agent sessions**.

```text
Orchestrator chat
       │
       ▼
Orchestration coordinator (Rust)
       │
       ├── Task graph and scheduling
       ├── Model and thinking selection
       ├── Worktree management
       ├── Progress and recovery
       └── Integration and verification
              │
       ┌──────┼──────┐
       ▼      ▼      ▼
    Agent A Agent B Agent C
       │      │      │
    Tree A  Tree B  Tree C
       └──────┼──────┘
              ▼
       Integration worktree
              │
              ▼
       Verified checkout
```

The model decides **what work needs doing**. The coordinator determines **how that work is executed, tracked, and safely integrated**.

- [ ] Introduce an Orchestrator session type independent of the existing work-mode picker.
- [ ] Create a dedicated Rust orchestration module under `desktop/src-tauri/src/agents/orchestrator/`.
- [ ] Extract reusable worktree and verification functionality from Swarm where appropriate, preserving existing Swarm behavior.
- [ ] Use the existing daemon's persistent chat execution path for both parent and child conversations.
- [ ] Keep orchestration independent of mounted React components, selected projects, and open tabs.

## 3. Creating an Orchestrator

Provide exactly three primary entry points using the same creation action.

### Projects Panel

Right-clicking a project:

```text
New agent
New Orchestrator
────────────────────
Open in terminal
...
```

### Command Palette

```text
Agent: New Orchestrator
```

### New tab dropdown

```text
New agent chat
New Orchestrator
New API chat
────────────────────
Browser
Terminal
...
```

Selecting any of these opens a dedicated Orchestrator chat in the correct project and editor group.

- [ ] Add **New Orchestrator** to the project context menu in `ProjectsPanel.tsx`.
- [ ] Register the command in `Workbench.page.tsx` using the existing command infrastructure.
- [ ] Add the option to `EditorTabs.tsx` beside New agent chat.
- [ ] Create a shared `openNewOrchestrator()` action following the existing `openNewAgentChat()` pattern.
- [ ] Preserve the originating project and editor group when opening the chat.
- [ ] Prevent ordinary empty-chat reuse from replacing an Orchestrator or converting an existing chat into one.
- [ ] Disable creation when no compatible agent runtime or harness is available, with an explanatory tooltip.
- [ ] Add a dedicated orchestration icon distinguishable from ordinary provider icons.

## 4. Orchestrator chat interface

Reuse the existing agent conversation interface, with a small number of Orchestrator-specific additions.

### Empty state

```text
                     Orchestrator

       Describe what you want to accomplish.
       I'll delegate independent tasks to agents,
       review their work, and verify the result.


 ┌─────────────────────────────────────────────────┐
 │ Describe your goal...                          │
 │                                                │
 │ Pi  ·  GPT-5.5  ·  High        Full Access   ↑ │
 └─────────────────────────────────────────────────┘
```

The user can select the parent harness, model, and thinking level using familiar controls. Agent mode and Full Access are fixed.

### Active run

Display a compact, live progress card inside the parent conversation.

```text
┌──────────────────────────────────────────────────┐
│ Orchestrating                          3 of 5    │
│ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━───────────────     │
│                                                  │
│ ✓ Notification schema              Completed     │
│ ● Rust backend                     2m 14s        │
│ ● Notification UI                  1m 48s        │
│ ● Settings                         1m 32s        │
│ ○ Integration                      Waiting       │
│                                                  │
│ 3 running · 1 waiting              Stop all      │
└──────────────────────────────────────────────────┘
```

Selecting an assignment opens its actual chat.

- [ ] Add an Orchestrator-specific empty state and tab identity.
- [ ] Reuse the existing model, harness, and thinking controls in `AgentComposerToolbar.tsx`.
- [ ] Replace editable permission and work-mode selectors with fixed Full Access and Agent indicators.
- [ ] Lock the active run's model configuration while work is underway.
- [ ] Create `OrchestratorRunCard.tsx` with live task status, elapsed time, dependency state, and navigation.
- [ ] Show task failures, pending questions, approvals, and integration blockers directly in the parent conversation.
- [ ] Report aggregate token usage and cost where the harness provides reliable usage data.
- [ ] Keep the parent conversation available for follow-up instructions and changes of direction.
- [ ] Retain completed run cards in conversation history.

## 5. Projects Panel hierarchy

The Projects Panel becomes the primary way to monitor and navigate the team.

```text
▾ ce-ade
   ├─ Fix terminal sizing
   ├─ Improve project search
   │
   ├─ ▾ Notification center             3/5
   │    ├─ ✓ Data model
   │    ├─ ● Backend commands
   │    ├─ ? Notification interface
   │    ├─ ● Settings
   │    └─ ○ Integration
   │
   └─ ▸ Refactor agent runtime          6/6
```

An expanded Orchestrator displays its children. A collapsed Orchestrator still communicates overall activity and whether attention is required.

### Status indicators

| State | Presentation |
|---|---|
| Planning | Planning indicator |
| Queued | Hollow circle |
| Waiting on dependency | Muted clock |
| Running | Existing running animation |
| Question | Existing question indicator |
| Approval required | Existing approval indicator |
| Reviewing | Review indicator |
| Completed | Checkmark |
| Failed | Error indicator |
| Cancelled | Muted stopped indicator |
| Integration blocked | Warning indicator |

- [ ] Extend chat session metadata with persistent parent-child relationships.
- [ ] Update `useProjectChats.ts` to construct Orchestrator hierarchies before sorting and filtering.
- [ ] Render expandable parent rows and indented child rows in `ProjectsPanel.tsx`.
- [ ] Reuse `ProjectChatRow.tsx` for child conversations wherever possible.
- [ ] Persist expansion state using the existing project tree preferences.
- [ ] Expand newly started Orchestrators automatically unless the user explicitly collapses them.
- [ ] Automatically reveal the parent when navigating to a child through another surface.
- [ ] Prevent child chats from appearing a second time as ordinary top-level conversations.
- [ ] Support both flat and provider-grouped Projects Panel layouts.
- [ ] Aggregate activity and attention without double-counting workers in project totals.
- [ ] Preserve active selection, keyboard navigation, context menus, search, and focus behavior.
- [ ] Ensure archived and completed Orchestrators retain accessible child transcripts.

## 6. Persistent data model

Separate the long-lived Orchestrator conversation from individual runs and assignments.

```text
Orchestrator
 ├─ Run 1: Implement notification center
 │   ├─ Task A → Child chat
 │   ├─ Task B → Child chat
 │   └─ Task C → Child chat
 │
 └─ Run 2: Add notification preferences
     ├─ Task D → Child chat
     └─ Task E → Child chat
```

This allows a user to continue working with the same Orchestrator without losing previous assignments or mixing execution states.

### Proposed entities

| Entity | Responsibility |
|---|---|
| `OrchestratorSession` | Parent chat identity, project, harness, authorization |
| `OrchestratorRun` | Goal, configuration snapshot, lifecycle, integration state |
| `OrchestratorTask` | Assignment, dependencies, acceptance criteria, ownership |
| `OrchestratorAttempt` | Execution attempt, child chat, model, result, usage |
| `OrchestratorWorktree` | Repository, branch, base commit, resulting commit |
| `OrchestratorEvent` | Ordered progress, decisions, and lifecycle changes |

- [ ] Add optional session relationship metadata to `desktop/types/agents.ts` and the corresponding Rust session records.
- [ ] Use stable record IDs rather than chat titles or display names for relationships.
- [ ] Add shared orchestration IPC types in `desktop/types/git.ts`.
- [ ] Store orchestration checkpoints separately from conversation messages.
- [ ] Persist task assignments, dependencies, model choices, worktree ownership, attempts, and verification results.
- [ ] Keep transcripts in the existing chat storage rather than duplicating their contents.
- [ ] Ensure existing chat records deserialize unchanged when orchestration metadata is absent.
- [ ] Preserve relationships across renames, project switches, restarts, and history restoration.

## 7. The orchestration engine

This is the core of the feature.

The Orchestrator should operate as a continuous coordination loop rather than generating a static batch of prompts and waiting for all of them to finish.

### Execution lifecycle

```text
Receive goal
     ↓
Investigate project
     ↓
Decompose into assignments
     ↓
Validate dependencies and ownership
     ↓
Launch ready agents in parallel
     ↓
Monitor results and questions
     ↓
Review completed work
     ↓
Create corrections or follow-up assignments
     ↓
Integrate combined changes
     ↓
Verify against original goal
     ↓
Deliver final response
```

### Assignment contract

Each subagent receives a focused assignment containing:

- A concise title and objective.
- Relevant project context and instructions.
- Files or modules it is expected to own.
- Dependencies and relevant prior results.
- Acceptance criteria.
- Selected model and thinking level.
- Its dedicated working directory.
- Expected verification and reporting requirements.

The parent should not blindly copy its entire conversation into every child. It should provide enough context to complete the assignment independently.

### Coordination tools

Expose dedicated, parent-only orchestration operations through ce-ade's agent tooling infrastructure.

| Operation | Purpose |
|---|---|
| `create_tasks` | Define assignments and dependencies |
| `start_tasks` | Schedule validated assignments |
| `list_tasks` | Inspect current orchestration state |
| `get_task_result` | Retrieve results, changes, and verification evidence |
| `send_task_instruction` | Give a worker additional direction |
| `retry_task` | Retry a failed assignment |
| `cancel_task` | Stop an unnecessary assignment |
| `wait_for_tasks` | Resume coordination when meaningful progress occurs |
| `request_integration` | Request integration of eligible results |
| `finish_run` | Complete the run after required checks |

These operations should be namespaced separately from ce-ade's existing project Tasks MCP.

- [ ] Implement a structured assignment contract and validate all model-generated requests.
- [ ] Build a dependency graph that rejects cycles, invalid references, and duplicate assignments.
- [ ] Launch independent assignments immediately when capacity is available.
- [ ] Start dependent assignments only after their prerequisites succeed.
- [ ] Allow the parent to add, revise, retry, or cancel assignments during execution.
- [ ] Return structured results to the parent when workers finish, fail, or become blocked.
- [ ] Resume the parent on meaningful events rather than continuously polling the model.
- [ ] Support investigation-only assignments that produce findings without code changes.
- [ ] Require the Orchestrator to review outcomes against the original goal before declaring completion.
- [ ] Prevent children from creating additional orchestration trees in the initial implementation.
- [ ] Prevent provider-native hidden delegation from becoming an untracked substitute for managed workers.

## 8. Model selection and thinking levels

The parent runs on the user's selected configuration. The Orchestrator may choose a different model and thinking level for every child, provided that model is available through the same harness.

For example:

| Assignment | Model selection | Thinking |
|---|---|---|
| Parent Orchestrator | User-selected model | High |
| Repository investigation | Faster model | Low |
| Architecture design | Strong reasoning model | High |
| Routine UI implementation | Balanced model | Medium |
| Complex backend implementation | Strong reasoning model | High |
| Test generation | Faster model | Medium |
| Final review | Parent model | High |

The examples describe selection strategies, not hardcoded model mappings.

- [ ] Provide the parent with a filtered catalog of available models and supported thinking levels.
- [ ] Reuse `agent-models.ts`, advertised model discovery, Model Ignore settings, and existing thinking-level normalization.
- [ ] Allow assignments to inherit the parent model or explicitly request another compatible model.
- [ ] Enforce the same harness at the Rust execution boundary.
- [ ] Reject unavailable, excluded, or unsupported model configurations before starting a child.
- [ ] Let the parent choose an alternative compatible model when a selection fails.
- [ ] Never silently switch harnesses.
- [ ] Display each child's actual model and thinking level in its chat and task details.
- [ ] Preserve the parent's selected model independently of child selections.

## 9. Subagent conversations

Each subagent should feel like a normal agent chat with a managed assignment rather than an opaque tool call.

```text
← Notification center  /  Implement Rust backend

Pi · Selected model · High
Running · 2m 14s

Assignment
Implement the notification storage commands and
their corresponding tests.

─────────────────────────────────────────────────

Agent messages
Tool calls
File changes
Test results
Questions and approvals

─────────────────────────────────────────────────

Managed by Notification center

                  Stop agent    Open orchestrator
```

- [ ] Create a real persisted chat record for every subagent.
- [ ] Stream messages, tool calls, changes, errors, and usage through the existing agent infrastructure.
- [ ] Add a breadcrumb linking back to the parent Orchestrator.
- [ ] Show the assignment, model, thinking level, worktree, and current status.
- [ ] Replace the ordinary child composer with managed-agent controls.
- [ ] Allow users to answer questions and permission requests directly inside child chats.
- [ ] Provide Stop and Retry actions.
- [ ] Route new freeform instructions through the parent to avoid conflicting assignments.
- [ ] Keep retry history and previous attempts accessible.
- [ ] Ensure opening a child never interrupts the parent or transfers its execution ownership.

## 10. Parallel execution and resource management

Parallelism should be useful without creating an uncontrolled number of agents, provider requests, or worktrees.

### Proposed initial defaults

| Setting | Default |
|---|---:|
| Concurrent workers per Orchestrator | 4 |
| Maximum assignments per run | 20 |
| Automatic retries per assignment | 2 |
| Automatic correction rounds | 2 |
| Nested Orchestrators | Disabled |

These are proposed starting limits, not provider restrictions.

- [ ] Add a bounded scheduler with queued, running, waiting, reviewing, and terminal states.
- [ ] Respect provider concurrency limits and rate-limit responses.
- [ ] Apply a shared capacity limit across simultaneous Orchestrators.
- [ ] Prioritize ready assignments that unblock other work.
- [ ] Avoid duplicate assignments and unnecessary agents for simple requests.
- [ ] Pause and explain when a run reaches its configured limits instead of continuing indefinitely.
- [ ] Surface elapsed time, worker count, and available usage information.
- [ ] Cancel queued work immediately when Stop All is selected.
- [ ] Cooperatively stop running workers and confirm termination before marking the run cancelled.
- [ ] Prevent late results from cancelled or superseded attempts from entering integration.

## 11. Git worktree isolation

Each coding subagent receives an independent Git worktree.

```text
Current checkout
    │
    └─ Committed HEAD: abc123
         ├─ orchestrator/<run>/backend
         ├─ orchestrator/<run>/frontend
         ├─ orchestrator/<run>/settings
         └─ orchestrator/<run>/integration
```

Subagents should not compete over the user's working files or accidentally overwrite each other's edits.

### Dirty checkout behavior

Unlike the existing Swarm worktree workflow, an Orchestrator can start when the user's checkout contains uncommitted changes.

The UI must clearly explain:

> Agents will work from the latest commit. Your uncommitted changes are excluded. Integration will wait until your checkout is clean.

The Orchestrator must never automatically stash, reset, or discard the user's changes.

- [ ] Reuse the managed worktree functionality in `agents/swarm/worktree.rs` and `git/worktrees`.
- [ ] Separate worktree creation eligibility from final integration eligibility.
- [ ] Capture the initial repository, branch, and committed HEAD.
- [ ] Create an isolated checkout for every coding assignment.
- [ ] Bind each child session to its assigned worktree using existing session checkout validation.
- [ ] Keep the parent project identity stable even when a child executes in another directory.
- [ ] Start dependent agents from the reviewed commits they require.
- [ ] Detect overlapping file ownership before parallel execution and introduce dependencies where necessary.
- [ ] Inspect actual file changes against the assignment before accepting results.
- [ ] Ensure project tasks execute against the correct worktree rather than the primary checkout.
- [ ] Preserve unmerged, conflicted, failed, or modified worktrees for recovery.
- [ ] Provide explicit cleanup actions for safely integrated worktrees.

Git worktrees isolate working files, **not Full Access permissions**. The product must not present them as a security sandbox.

## 12. Automatic integration and verification

The Orchestrator should integrate work automatically when it can prove that the combined result is suitable for integration.

### Integration pipeline

```text
Worker A ── Completed ── Reviewed ──┐
Worker B ── Completed ── Reviewed ──┼── Integration tree
Worker C ── Completed ── Reviewed ──┘          │
                                               ▼
                                      Combined checks
                                               │
                                      ┌────────┴────────┐
                                      │                 │
                                    Passed            Failed
                                      │                 │
                              Fast-forward         Repair task
                              user branch          or halt
```

### Automatic integration requirements

All of the following must be true:

- Required assignments have completed successfully.
- The Orchestrator has reviewed their results.
- The combined changes merge without unresolved conflicts.
- Required verification tasks pass against the combined result.
- The tested commit has not changed.
- The destination checkout is clean.
- The destination branch and original base commit still match.
- There is no conflicting Git operation or cancellation request.

- [ ] Create a dedicated integration worktree containing the accepted worker commits.
- [ ] Reuse existing worktree verification task discovery and execution.
- [ ] Determine applicable verification requirements before starting coding assignments.
- [ ] Run combined verification against the integration checkout, not the original checkout.
- [ ] Create targeted correction assignments when verification fails and retry limits permit.
- [ ] Require fresh verification after every correction.
- [ ] Automatically fast-forward the destination to the exact verified commit when all conditions pass.
- [ ] Block automatic integration when required checks are unavailable or cannot complete.
- [ ] Detect a dirty checkout, changed branch, moved HEAD, or merge conflict and preserve the integration result.
- [ ] Provide **Retry integration**, **View changes**, and **Open worktree** recovery actions.
- [ ] Never automatically push, publish, force-merge, or overwrite unrelated changes.
- [ ] Distinguish **Completed and integrated** from **Completed, awaiting integration** in the final response.

## 13. Permissions and authorization

Orchestrator supports exactly one execution configuration:

```text
Work mode:    Agent
Permissions:  Full Access
```

Both parent and children use this configuration.

Before the first run, present a confirmation explaining the scope.

```text
Start Orchestrator with Full Access?

The Orchestrator and its subagents will be able to
read and modify files and execute commands using
Full Access.

Agents will work in separate Git worktrees.
Verified changes can be integrated automatically.

Your other chats will keep their existing permissions.

                         Cancel    Start Orchestrator
```

- [ ] Require explicit authorization before the first Orchestrator execution.
- [ ] Scope authorization to the Orchestrator and its managed children.
- [ ] Leave ordinary agent settings and existing chats unchanged.
- [ ] Enforce Agent mode and Full Access in Rust as well as the frontend.
- [ ] Reject creation or execution when the applicable policy forbids Full Access.
- [ ] Preserve existing Always Ask rules, hard denials, question handling, and project rules.
- [ ] Prevent custom mode specifications, slash commands, or provider changes from overriding the fixed execution contract.
- [ ] Restrict orchestration controls to the owning parent and authorized UI actions.
- [ ] Ensure ordinary agents cannot claim an Orchestrator identity or launch managed workers through fabricated requests.
- [ ] Revalidate authorization after relevant policy changes or invalidated ownership.

## 14. Persistence, background execution, and recovery

An Orchestrator must continue operating when the user opens another chat, closes its tab, or switches projects.

Closing a tab is not the same as stopping an Orchestrator.

- [ ] Maintain orchestration state in the native runtime rather than React component state.
- [ ] Persist checkpoints before and after meaningful lifecycle transitions.
- [ ] Reconnect to existing daemon turns using the current running-turn and join mechanisms.
- [ ] Restore parent and child activity after a frontend reload.
- [ ] Reconcile interrupted runs against actual daemon state, worktree ownership, and saved commits after an application restart.
- [ ] Prevent duplicate worker launches when reconnecting after a lost response.
- [ ] Pause for recovery when the coordinator cannot establish whether a previous action completed.
- [ ] Resume completed dependencies without rerunning successful assignments unnecessarily.
- [ ] Preserve user drafts, active tabs, focus, and scroll positions during background updates.
- [ ] Keep activity scoped to its originating project.
- [ ] Require confirmation before archiving or deleting an Orchestrator with active workers.
- [ ] Preserve access to historical child conversations after a run completes.

## 15. Failure handling

The Orchestrator should remain useful when individual assignments fail rather than treating the entire run as one indivisible operation.

| Failure | Expected behavior |
|---|---|
| Worker encounters an error | Retry or create a correction assignment |
| Selected model unavailable | Choose another available model through the same harness |
| Provider rate limit | Back off and queue affected work |
| Worker asks a question | Surface it in the child, parent, and Projects Panel |
| Worker needs approval | Wait for the user's decision |
| Worker is stopped | Block dependent assignments until replanned |
| Independent worker fails | Allow unrelated work to continue |
| Merge conflict | Preserve the integration tree and report affected files |
| Verification fails | Assign repairs and rerun verification |
| Destination checkout dirty | Wait for integration eligibility |
| Destination HEAD changes | Require reconciliation and fresh verification |
| Application interruption | Recover from checkpoints without duplicating work |
| Parent cancelled | Stop descendants and prevent automatic integration |

- [ ] Implement explicit recoverable and terminal failure states.
- [ ] Propagate dependency failures without incorrectly marking downstream work successful.
- [ ] Give the parent enough structured evidence to diagnose failures and revise assignments.
- [ ] Retain failed worker transcripts and relevant verification output.
- [ ] Provide actionable recovery controls instead of generic error notices.
- [ ] Ensure partially completed work is reported honestly in the final summary.

## 16. Proposed code organization

Keep Orchestrator-specific logic out of the already large `ProjectsPanel.tsx` and `stores/agents.ts` files wherever practical.

### Rust

```text
desktop/src-tauri/src/agents/
├─ orchestrator.rs
└─ orchestrator/
   ├─ types.rs
   ├─ coordinator.rs
   ├─ scheduler.rs
   ├─ tools.rs
   ├─ sessions.rs
   ├─ routing.rs
   ├─ worktrees.rs
   ├─ integration.rs
   ├─ checkpoint.rs
   └─ tests.rs
```

### Frontend

```text
desktop/frontend/src/
├─ components/
│  ├─ Agent/
│  │  └─ Orchestrator/
│  │     ├─ OrchestratorEmptyState.tsx
│  │     ├─ OrchestratorRunCard.tsx
│  │     ├─ OrchestratorTaskRow.tsx
│  │     ├─ OrchestratorChildHeader.tsx
│  │     ├─ OrchestratorAccessDialog.tsx
│  │     └─ OrchestratorIntegration.tsx
│  └─ Panels/ProjectsPanel/
│     ├─ OrchestratorChatRow.tsx
│     └─ orchestrator-tree.ts
└─ lib/
   ├─ orchestrator.ts
   └─ stores/
      └─ orchestrator.ts
```

### IPC

- [ ] Add typed commands for creating, starting, inspecting, recovering, stopping, and retrying Orchestrator runs.
- [ ] Add typed commands for worker control and integration recovery.
- [ ] Register commands in `desktop/src-tauri/src/lib.rs`.
- [ ] Define camelCase contracts in `desktop/types/git.ts`.
- [ ] Add frontend wrappers in `desktop/frontend/src/lib/git-client.ts`.
- [ ] Implement revisioned orchestration events and snapshot reconciliation.
- [ ] Keep ordinary agent transcript streaming on the existing agent event path.

## 17. Implementation order

Develop this in vertical slices so each milestone produces something independently testable.

### Phase 1 — Creation and persistent hierarchy

- [ ] Implement session metadata and Orchestrator creation.
- [ ] Add the three launch surfaces.
- [ ] Implement the dedicated composer and authorization dialog.
- [ ] Render test parent-child sessions in the Projects Panel.
- [ ] Verify expansion, navigation, persistence, and ordinary chat isolation.

**Milestone:** An Orchestrator can be created, reopened, and display persistent child conversations.

### Phase 2 — Real parallel subagents

- [ ] Implement the native coordinator and assignment contract.
- [ ] Implement parent-only orchestration tools.
- [ ] Launch real persistent child sessions concurrently.
- [ ] Implement model and thinking-level selection.
- [ ] Return structured worker results to the parent.
- [ ] Implement live progress, questions, approvals, stop, and retry.

**Milestone:** An Orchestrator can autonomously delegate multiple investigation tasks and synthesize their results.

### Phase 3 — Parallel coding

- [ ] Implement managed worker worktrees.
- [ ] Implement dependency-aware scheduling and file ownership.
- [ ] Capture worker changes and resulting commits.
- [ ] Implement parent review and correction assignments.
- [ ] Support starting from committed HEAD with local changes present.

**Milestone:** Multiple agents can implement independent parts of a feature without editing the user's working checkout.

### Phase 4 — Automatic integration

- [ ] Implement the integration worktree and combined verification.
- [ ] Implement automatic fast-forward promotion.
- [ ] Add conflict, dirty checkout, missing check, and changed-base recovery.
- [ ] Display integration results and retained worktrees.

**Milestone:** A complete coding request can progress from a single prompt to verified, automatically integrated changes.

### Phase 5 — Reliability and polish

- [ ] Implement checkpoint recovery and daemon reconnection.
- [ ] Add resource limits, retry policies, and aggregate usage.
- [ ] Complete archive, history, search, and project activity integration.
- [ ] Refine accessibility, keyboard navigation, narrow layouts, and themes.
- [ ] Document Orchestrator behavior and its distinction from Swarm.

**Milestone:** Orchestrator is suitable for everyday development workflows.

## 18. Verification and acceptance criteria

### Automated coverage

- [ ] Test parent-child session serialization and compatibility with old chat records.
- [ ] Test dependency ordering, concurrency limits, circular dependencies, and duplicate requests.
- [ ] Test harness enforcement, ignored models, and unsupported thinking levels.
- [ ] Test authorization boundaries and ordinary chat permission isolation.
- [ ] Test child cancellation, retry, delayed results, and parent cancellation.
- [ ] Test independent worktrees, dependent worktrees, and conflicting changes.
- [ ] Test integration with clean, dirty, moved, and switched destination branches.
- [ ] Test failed checks and missing verification tasks.
- [ ] Test restart recovery and duplicate dispatch prevention.
- [ ] Run **TS Check**, **Cargo Check**, and relevant frontend and Rust regression suites.

### Native desktop verification

- [ ] Create an Orchestrator through all three entry points.
- [ ] Start a request that produces at least three genuinely concurrent workers.
- [ ] Confirm workers use different supported models or thinking levels through the same harness.
- [ ] Expand and collapse the Orchestrator while workers are running.
- [ ] Open each child and confirm live transcript streaming.
- [ ] Answer a child question and permission request.
- [ ] Stop and retry an individual worker.
- [ ] Switch projects and verify background progress remains correctly scoped.
- [ ] Close and reopen the parent tab without interrupting execution.
- [ ] Verify successful automatic integration against the exact tested commit.
- [ ] Verify uncommitted user changes remain untouched.
- [ ] Verify a merge conflict cannot modify the primary checkout.
- [ ] Restart during execution and confirm recovery without duplicate agents.
- [ ] Inspect the actual native UI using the ce-ade debug feedback MCP in light and dark themes, including narrow panel layouts.

## 19. First-release boundaries

To keep the initial implementation focused, defer the following:

- Recursive subagent trees.
- Cross-harness delegation.
- Direct freeform conversations with managed children.
- Manually designed agent teams and reusable team templates.
- A separate visual workflow or node-graph editor.
- Distributed execution across connected computers.
- Automatic pushing, publishing, or pull request creation.
- Automatic integration across multiple repositories as one atomic operation.

The first release should prioritize one excellent workflow: **describe a goal, watch a team of real agents work in parallel, inspect any conversation, and receive a verified, integrated result.**