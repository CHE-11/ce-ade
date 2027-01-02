---
schema: ce-ade-plan/v1
agent: pi
sessionId: chat-8d480dad-2fff-4c59-95b5-2018d533fea5
turnId: plan-d4018985-e872-4d78-883c-1a3b4b7ebb47
status: active
createdAt: 2027-01-02T03:18:50.089Z
updatedAt: 2027-01-02T08:46:04.595Z
---
# Plan: Orchestrator — parallel agents with a shared goal

Introduce **Orchestrator**, a persistent type of agent chat that breaks down a request into independent tasks, launches subagents in parallel, monitors their progress, reviews their work, integrates their changes, and delivers a verified result.

The user works primarily with the Orchestrator while retaining visibility into every subagent's conversation and progress.

**Build status:** Core implementation, persistent hierarchy, explicit assignment retirement, interaction recovery, background transcript reconciliation, project guidance, AI History hierarchy, and the redesigned transcript and run summary are implemented. Targeted automated checks pass. Additional native acceptance and provider-specific reliability checks remain outstanding.

**Latest confirmed evidence:**

- `TS Check` run 24 passed, including UI encoding and TypeScript, after the latest transcript and summary changes.
- `Orchestrator transcript rendering and chat regressions` run 46 passed 41 tests.
- `Chat summary, virtualization and code labels` run 44 passed 12 tests.
- `Transcript grouping and virtualization with TS resolution` run 43 passed eight tests, also included in run 44.
- **53 distinct frontend regressions passed for the latest presentation scope**, without counting overlapping runs twice.
- `Orchestrator native transcript layout` run 45 passed its Windows WebView test, exercising eight combinations of light/dark mode, 320px/768px width and 12px/18px chat text.
- The native fixture confirmed configured typography and line height, Markdown lists and code, long-path wrapping, disclosure behavior, focus retention, assignment navigation and absence of horizontal transcript overflow.
- Reused the existing shared `Run Dev Hidden` run 8 rather than starting another development server.
- Confirmed the native development application was ready on profile `dev`, PID 43396.
- Inspected the existing Codex parent and worker after the latest presentation changes through targeted native screenshots.
- Confirmed the parent displays the goal, clear update headings, review checkpoint, inclusion labels, five reviewed assignments, blocked integration state, retry action, formatted summary, disclosure controls and reported token usage.
- Confirmed the settled run card is in the conversation rather than a separately scrolling results panel.
- Confirmed the worker displays a concise assignment, guidance labels, clearly separated assignment report and compact assignment information with parent navigation.
- Restored the previously active file tab and confirmed the native test checkout remained clean on `main`.
- The original `hello-world-1.md` file tab reports that the file is unavailable in the primary checkout. The reviewed work remains awaiting integration; no retry or checkout modification was performed.
- Existing Tauri missing-callback warnings remain observable during development reloads and navigation. Their effect on live managed execution remains unverified.
- Scoped Git whitespace checks, staged whitespace checks, unmerged-entry checks and trailing-whitespace checks for new Orchestrator files passed.
- No provider prompt, Full Access authorization or integration action was initiated merely to stage evidence.

**Previously confirmed broader regression evidence:**

- `TS Check` run 351 passed.
- `Cargo Check` run 311 passed with existing dead-code warnings.
- `Orchestrator archive and chat tests` run 353 passed 79 tests.
- `Orchestrator and managed approval tests` run 314 passed 31 tests.
- `Orchestrator neighboring history search` run 340 passed 11 tests.
- The previous broader checkpoint established 121 distinct targeted passing regressions.
- The latest 53 frontend tests include overlapping coverage and should not simply be added to the former total.
- Native coverage includes managed guidance selection, conditional project rules, saved inclusion metadata, assignment retirement, dependency protection, replacement work, authorization, managed approvals, replacement models, cancellation transitions, verification requirements, correction dependencies, checkpoint recovery, durable verification evidence and disposable Git worktrees.
- Frontend coverage includes AI History family grouping, archived-parent context, date-bucket preservation, legacy assignment formatting, structured coordination replies, collapsed previous runs, blocked integration presentation, prompt/history races, managed interaction restoration, keyboard navigation, merged-project relationship isolation, archived-record resolution, retirement reporting, installed-harness availability, archive confirmation, ordinary chats and project switching.
- Earlier native presentation inspection used `Run Dev` run 242, PID 44036, and confirmed the parent, five child conversations, separate archived family, guidance labels and active-tab selection.

The user previously requested that broader live acceptance remain unchecked and that manual acceptance instructions be provided.

Checkboxes distinguish supported implementation work from outstanding verification and native acceptance. Observing an existing run does not establish every execution scenario in section 18.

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
| Project guidance | Applicable rules and skill catalog provided to parent and workers |
| File isolation | Separate Git worktrees |
| Integration | Automatic when checks pass and no conflicts exist |
| Dirty checkout | Start from committed HEAD; exclude local edits and defer integration |
| Child interaction | View, answer questions, approve, stop, and retry |
| New instructions | Sent through the Orchestrator |
| Authorization | Confirm Full Access before execution, without changing ordinary chats |
| History | Expandable Orchestrator families with indented assignment conversations |
| Transcript | Consistent chat typography, concise updates and expandable action details |
| Run summary | Outcome-first Markdown summary within the conversation scrollback |

For example, a Pi Orchestrator can delegate to any compatible model available through Pi, including models from different underlying providers.

The current implementation limits compatible harnesses to installed, enabled Pi, Claude, and Codex. Other harnesses need separate compatibility and delegation-control verification before being enabled.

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
| `agent_rules.rs` | Project guidance and conditional rule selection |
| `skills.rs` | Project and library skill discovery |
| `lib/agent-models.ts` | Model availability and thinking capabilities |
| `lib/stores/agents.ts` | Streaming, chat state, questions, approvals |
| `AgentTranscript.tsx` | Conversation rendering, virtualization and scroll restoration |
| `AgentMarkdown.tsx` | Formatted replies and run summaries |
| `ProjectsPanel.tsx` | Project hierarchy, activity, and chat navigation |
| `AIHistoryPanel.tsx` | Persistent conversation discovery and reopening |

The important distinction is that existing Swarm workers use temporary, unattended conversations. Orchestrator subagents need to be **real, persistent, independently viewable agent sessions**.

```text
Orchestrator chat
       │
       ▼
Orchestration coordinator (Rust)
       │
       ├── Task graph and scheduling
       ├── Model and thinking selection
       ├── Project guidance
       ├── Worktree management
       ├── Progress and recovery
       └── Integration and verification
              │
              ▼
       Persistent daemon chats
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

- [x] Introduce an Orchestrator session type independent of the existing work-mode picker.
- [x] Create a dedicated Rust orchestration module under `desktop/src-tauri/src/agents/orchestrator/`.
- [x] Extract reusable worktree and verification functionality from Swarm where appropriate, preserving existing Swarm behavior.
- [x] Use the existing daemon's persistent chat execution path for both parent and child conversations.
- [x] Keep orchestration independent of mounted React components, selected projects, and open tabs.
- [x] Resolve managed project guidance at native dispatch without depending on the currently selected frontend project.
- [x] Separate provider instructions from the concise parent and child messages displayed in conversations.
- [x] Reuse the existing transcript and Markdown rendering infrastructure for settled Orchestrator summaries.
- [x] Keep presentation and disclosure state independent of the native execution lifecycle.

Evidence: Native coordinator, persistent session dispatch, managed chat metadata, shared Git infrastructure and guidance dispatch compile. Existing Swarm worktree regressions passed in run 314.

Managed interaction restoration uses a separate read-only native command instead of taking over the daemon follower. Runs 353 and 46 confirmed the frontend store does not call the ordinary join path for coordinated restoration.

Background completion removes only the affected managed conversation's obsolete cached state. Managed starts overlapping history loading preserve one prompt, one live reply and applicable inclusion metadata.

`AgentChat.tsx` supplies the existing conversation renderer to `OrchestratorComposer.tsx`, which places settled summaries within `AgentTranscript.tsx` while retaining live execution controls near the composer.

Actual native background execution and interruption remain subject to section 18.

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

- [x] Add **New Orchestrator** to the project context menu in `ProjectsPanel.tsx`.
- [x] Register the command in `Workbench.page.tsx` using the existing command infrastructure.
- [x] Add the option to `EditorTabs.tsx` beside New agent chat.
- [x] Create a shared `openNewOrchestrator()` action following the existing `openNewAgentChat()` pattern.
- [x] Preserve the originating project and editor group when opening the chat.
- [x] Prevent ordinary empty-chat reuse from replacing an Orchestrator or converting an existing chat into one.
- [x] Disable creation when no compatible agent runtime or harness is available, with an explanatory tooltip.
- [x] Add a dedicated orchestration icon distinguishable from ordinary provider icons.

Evidence: Shared creation and availability checks are implemented in `desktop/frontend/src/lib/orchestrator.ts`. Native runtime discovery reports installed compatible CLIs. Command Palette entries with explanatory disabled reasons remain discoverable without allowing execution.

Runs 353 and 46 verified unavailable runtimes, missing installations, disabled harnesses, Model Ignore, custom policy restrictions and delayed creation responses after project changes.

The enabled native dropdown item was visually confirmed during earlier restricted debug navigation. The dedicated icon appears between New agent chat and New API chat.

Actual creation from all three entry points and native unavailable-state presentation remain acceptance checks.

## 4. Orchestrator chat interface

Reuse the existing agent conversation interface with dedicated Orchestrator presentation, clear progress reporting and an outcome-first final summary.

### Empty state

```text
                     Orchestrator

       Describe your goal.
       I'll assign independent work to agents,
       review their findings, and verify the result.


 ┌─────────────────────────────────────────────────┐
 │ Describe your goal...                          │
 │                                                │
 │ Pi  ·  GPT-5.5  ·  High        Full Access   ↑ │
 └─────────────────────────────────────────────────┘
```

The user can select the parent harness, model, and thinking level using familiar controls. Agent mode and Full Access are fixed.

### Conversation

Use the user's normal chat text size and line height as the foundation. Establish hierarchy through spacing, font weight, meaningful labels, icons and restrained status colors rather than arbitrary text sizes.

```text
                                   User's goal
                       6 rules included   3 skills included

Orchestrator update                         ▸ 6 actions

I've divided the request into five assignments.

─────────────────────────────────────────────────────
At review start · 0 of 5 reviewed

Orchestrator update                         ▸ 2 actions

All five assignments have been reviewed.
```

Review checkpoints communicate historical progress rather than implying they are the current count.

### Active run

Keep immediate execution controls accessible near the composer while the conversation remains readable.

```text
Running             2 of 5 reviewed        Stop all

━━━━━━━━━━━━━━━━━━━━━━━━────────────────────────────

✓ Design notification schema                 Reviewed
● Implement Rust backend                    Running
● Build notification UI                     Running
● Create notification settings              Running
○ Integration and testing                   Waiting

▾ Assignments (5)       ▸ View changes
▸ Worktrees and checks  ▸ Goal and instructions

Reported usage
```

### Settled run

Completed and blocked runs belong inside the conversation. They should not permanently consume a separate vertical pane or require another scrollbar to read the result.

```text
┌─────────────────────────────────────────────────┐
│ Completed, awaiting integration  5 of 5 reviewed│
│                                                 │
│ Required validation is unavailable.              │
│ Changes retained, not integrated.                │
│                              Retry integration  │
├─────────────────────────────────────────────────┤
│ Run summary                                     │
│                                                 │
│ Formatted explanation of the result, including   │
│ relevant files, checks and remaining work.       │
├─────────────────────────────────────────────────┤
│ ▸ Assignments (5)      ▸ View changes           │
│ ▸ Worktrees and checks ▸ Goal                   │
├─────────────────────────────────────────────────┤
│ Reported usage · input and output tokens        │
└─────────────────────────────────────────────────┘

▸ Previous runs
```

The status, reviewed count and actionable blocker appear before the summary. Detailed diagnostics remain available on demand.

- [x] Add an Orchestrator-specific empty state and tab identity.
- [x] Reuse the existing model, harness, and thinking controls in `AgentComposerToolbar.tsx`.
- [x] Replace editable permission and work-mode selectors with fixed Full Access and Agent indicators.
- [x] Lock the active run's model configuration while work is underway.
- [x] Create `OrchestratorRunCard.tsx` with live task status, elapsed time, dependency state, and navigation.
- [x] Show task failures, pending questions, approvals, and integration blockers directly in the parent conversation.
- [x] Report aggregate token usage and cost where the harness provides reliable usage data.
- [x] Keep the parent conversation available for follow-up instructions and changes of direction.
- [x] Retain completed run cards in conversation history.
- [x] Distinguish retired assignments from completed assignments and display the parent's reason for excluding them.
- [x] Validate historical assignment links against their actual saved records before navigating.
- [x] Improve typography, spacing, status hierarchy and wrapping in the parent and child conversations.
- [x] Make run cards collapsible and show previous runs collapsed initially.
- [x] Keep generated review messages visually distinct from user-authored goals.
- [x] Present structured coordinator fallback responses as readable updates while retaining their original details.
- [x] Move integration blockers and corresponding recovery controls above the task list.
- [x] Display rule and skill inclusion metadata beneath managed messages.
- [x] Confirm the refined parent appearance and visible integration blocker in the native dark-theme desktop application.
- [x] Apply `--chat-text-size` and `--chat-line-height` consistently to managed conversation content and run summaries.
- [x] Use readable heading weights, spacing and icons instead of inconsistent miniature uppercase labels.
- [x] Present actions as compact expandable controls alongside update and report headings.
- [x] Replace stacked transcript cards with a flatter conversation structure for managed sessions.
- [x] Label historical review progress clearly to distinguish it from current run progress.
- [x] Render run summaries through `AgentMarkdown` with lists, emphasis and code support.
- [x] Place settled run summaries in the existing transcript scrollback.
- [x] Keep active run controls accessible near the composer.
- [x] Display live progress indicators only during active execution.
- [x] Show pending input counts and identify assignments waiting for permission or questions.
- [x] Ignore requests without an associated turn when deriving assignment attention.
- [x] Group assignments, changes, checks and goals into responsive expandable sections.
- [x] Preserve the current outcome, explanation and recovery action above secondary diagnostics.
- [x] Group older runs under a collapsed Previous runs disclosure.
- [x] Improve wrapping of short filenames and long worktree paths.
- [x] Provide visible keyboard focus and accessible disclosure states.
- [x] Verify managed summary typography and disclosure behavior across eight isolated native layout configurations.
- [x] Confirm the redesigned parent and worker presentations using existing native conversations.
- [ ] Verify real live-to-settled transitions, scroll restoration and long-running interactive behavior during authorized provider execution.

Evidence: `OrchestratorComposer.tsx`, `OrchestratorRunCard.tsx`, `AgentChat.tsx`, `AgentTranscript.tsx`, `orchestrator-transcript.ts` and scoped styles in `index.css` separate readable conversation content from execution details.

The native Codex parent displayed the original goal, six rules, three skills, concise review progress, Orchestrator updates, five reviewed assignments and a clear **Completed, awaiting integration** status. The blocked validator explanation and Retry integration action were visible together at the top of the run card.

The latest desktop inspection confirmed a single conversation scrollback for the finished result, a two-column disclosure layout in the narrow editor, readable inline filenames, action counts and reported usage.

Run 46 confirmed Markdown summaries, live-versus-settled rendering, collapsed previous runs, honest retirement reporting, integration blocker ordering, structured reply formatting and neighboring chat behavior.

Run 44 verified transcript grouping, incremental layout calculation, search offsets, streamed-tail behavior and action grouping.

Run 45 exercised the real React transcript and run card in an isolated Windows WebView with the project's Tailwind stylesheet, including light and dark mode, 320px and 768px widths, and 12px and 18px text. All eight configurations passed the layout and interaction assertions.

Full interactive provider execution and comprehensive desktop accessibility acceptance remain open.

## 5. Projects Panel and AI History hierarchy

The Projects Panel should display the Orchestrator as the parent of its assignments.

```text
Projects
 └─ ce-ade
     ├─ Ordinary agent chat
     └─ ▾ Notification center
          ├─ Design notification schema
          ├─ Implement Rust backend
          ├─ Build notification UI
          ├─ Create notification settings
          └─ Integration and testing
```

AI History should present the same family relationship while retaining archived conversations, chronological history, provider grouping and search.

```text
Last hour
 ├─ ▾ Orchestrator
 │    ├─ Create hello-world-1.md
 │    ├─ Create hello-world-2.md
 │    └─ Create hello-world-3.md
 ├─ ▾ Archived Orchestrator
 │    └─ Previous assignment
 └─ Ordinary agent conversation
```

### Status indicators

The parent should report useful aggregate progress and attention requirements while preserving the individual status of every child.

- Planning and active execution.
- Waiting on dependencies.
- Running and stopping.
- Awaiting user input or approval.
- Submitted for review.
- Reviewed.
- Failed, stopped or retired.
- Verifying, integrated or blocked.

- [x] Extend chat session metadata with persistent parent-child relationships.
- [x] Update `useProjectChats.ts` to construct Orchestrator hierarchies before sorting and filtering.
- [x] Render expandable parent rows and indented child rows in `ProjectsPanel.tsx`.
- [x] Reuse `ProjectChatRow.tsx` for child conversations wherever possible.
- [x] Persist expansion state using the existing project tree preferences.
- [x] Expand newly started Orchestrators automatically unless the user explicitly collapses them.
- [x] Automatically reveal the parent when navigating to a child through another surface.
- [x] Prevent child chats from appearing a second time as ordinary top-level conversations.
- [x] Support both flat and provider-grouped Projects Panel layouts.
- [x] Aggregate activity and attention without double-counting workers in project totals.
- [x] Scope merged hierarchy membership to the originating project and harness.
- [x] Add parent-child arrow-key navigation and accessible hierarchy levels.
- [x] Expose collapsed assignments while panel Find is active without permanently rewriting the saved team expansion state.
- [x] Display Orchestrators as expandable AI History parents with indented assignment conversations.
- [x] Reuse roster-based family membership for chronological and provider-grouped AI History layouts.
- [x] Keep related conversations together across chronological date buckets.
- [x] Include the owning parent as context when a child matches a history search.
- [x] Preserve archived families, saved transcripts, ordinary agent conversations and API chat ordering.
- [x] Show child activity and pending interaction indicators on collapsed AI History parents.
- [x] Follow the active editor tab when switching between existing parent and child chats.
- [x] Reveal the owning History family when a new child selection is made without repeatedly overriding manual collapse.
- [x] Verify the native chronological AI History hierarchy for an actual five-assignment parent and a separate archived family.
- [x] Verify native parent-child selection highlighting through existing editor tabs.
- [ ] Preserve active selection, keyboard navigation, context menus, search, and focus behavior across the complete native layout matrix.
- [ ] Ensure archived and completed Orchestrators retain accessible child transcripts through the complete native lifecycle.

Evidence: `orchestrator-tree.ts` provides `indexTeams()`, `orchestrationRows()` and `historyTeams()`. Membership is indexed before presentation sorting. Child references remain scoped by originating roster and harness. A missing parent does not hide an orphaned transcript.

The AI History implementation anchors each family at the first applicable history result, preserves ordered matching siblings and keeps them in the parent's bucket. Search expansion does not rewrite manual family collapse preferences.

Runs 353 and 46 verified family membership, archive context, date-bucket alignment, cross-harness isolation and ordinary chat regressions. Run 340 verified neighboring chronological ordering, provider search and API chat behavior.

Native screenshots confirmed actual parent and assignment rows in both Projects and AI History. A separate archived family remained identifiable. A stale selected-row mismatch observed while navigating existing tabs was fixed and visually rechecked.

The latest transcript inspection also confirmed the corresponding AI History selection followed the existing parent and worker tabs.

Remaining acceptance includes grouped, merged, virtualized and narrow layouts, manual ordering, complete keyboard behavior, search interaction, context menus, archive reopening and focus restoration.

## 6. Persistent data model

Use existing conversation storage for parent and worker transcripts. Store the orchestration checkpoint separately.

### Proposed entities

| Entity | Purpose |
|---|---|
| Orchestrator | Stable parent chat and ownership |
| Run | Goal, lifecycle, branch, base, verification and results |
| Assignment | Objective, acceptance criteria, ownership and dependencies |
| Attempt | Actual worker chat, model, instructions, worktree and outcome |
| Guidance | User-mentioned file selectors and linked skill identifiers |
| Worktree | Managed checkout identity, paths and commits |
| Verification | Saved requirements and exact verified commit |
| Checkpoint | Revisioned recoverable orchestration state |

- [x] Add optional session relationship metadata to `desktop/types/agents.ts` and the corresponding Rust session records.
- [x] Use stable record IDs rather than chat titles or display names for relationships.
- [x] Add shared orchestration IPC types in `desktop/types/git.ts`.
- [x] Store orchestration checkpoints separately from conversation messages.
- [x] Persist task assignments, dependencies, model choices, worktree ownership, attempts, and verification results.
- [x] Keep transcripts in the existing chat storage rather than duplicating their contents.
- [x] Ensure existing chat records deserialize unchanged when orchestration metadata is absent.
- [x] Preserve retired assignment identities, reasons and attempt history in checkpoints.
- [x] Persist guidance selectors without storing complete rule or skill bodies in orchestration checkpoints.
- [x] Preserve the actual included rule and skill names with each managed conversation message.
- [x] Keep old checkpoints readable when guidance metadata is absent.
- [ ] Preserve relationships across renames, project switches, restarts, and history restoration.

Evidence: The parent references its own stable `orchestratorId`; child sessions reference the parent ID. Revisioned JSON checkpoints are stored under the application state folder's `orchestrators` directory.

`Guidance` uses default deserialization for older checkpoints. `managedIncludes` records inclusion names with the concise user-facing message rather than saving provider-only instructions as the displayed request.

Native tests in run 314 verified compatibility, managed prompt labels and checkpoint behavior. Runs 353 and 46 verified archived-record identity, navigation guards and history merging.

The latest UI changes reuse persisted summaries without changing checkpoint or transcript storage requirements.

## 7. The orchestration engine

The parent model decides the work breakdown. Rust owns validation, scheduling, persistence, dispatch and integration.

### Execution lifecycle

1. Validate the project, harness, authorization and model.
2. Capture the repository, branch, committed HEAD and verification requirements.
3. Start parent planning in an isolated review checkout.
4. Receive and validate structured assignments.
5. Construct dependencies and resolve overlapping ownership.
6. Launch eligible workers within shared capacity.
7. Collect structured worker results and changes.
8. Resume parent review on meaningful events.
9. Accept, revise, retry, cancel or retire assignments.
10. Run combined verification for editing work.
11. Request targeted corrective assignments when appropriate.
12. Promote only the exact verified commit when all safety conditions hold.
13. Retain an accurate final summary and recoverable history.

### Assignment contract

Each assignment includes:

- Stable ID.
- Concise title and objective.
- Acceptance criteria.
- Exact owned file paths.
- Prerequisite assignment IDs.
- Optional compatible model and thinking level.

An empty ownership list denotes investigation-only work.

### Coordination tools

The parent-only `ce-ade-orchestrator` MCP server provides:

- `list_tasks`
- `get_task_result`
- `create_tasks`
- `send_task_instruction`
- `retry_task`
- `cancel_task`
- `retire_task`
- `start_tasks`
- `wait_for_tasks`
- `request_integration`
- `finish_run`

The coordinator validates staged decisions before applying them. A structured JSON fallback remains available for harnesses unable to use the coordination tools.

- [x] Implement a structured assignment contract and validate all model-generated requests.
- [x] Build a dependency graph that rejects cycles, invalid references, and duplicate assignments.
- [x] Launch independent assignments immediately when capacity is available.
- [x] Start dependent assignments only after their prerequisites succeed.
- [x] Allow the parent to add, revise, retry, or cancel assignments during execution.
- [x] Return structured results to the parent when workers finish, fail, or become blocked.
- [x] Resume the parent on meaningful events rather than continuously polling the model.
- [x] Support investigation-only assignments that produce findings without code changes.
- [x] Require the Orchestrator to review outcomes against the original goal before declaring completion.
- [x] Prevent children from creating additional orchestration trees in the initial implementation.
- [x] Allow explicit retirement and replanning of unnecessary stopped work without treating it as successful.
- [x] Reject retirement while a worker is running or stopping, or while a required assignment depends on it.
- [ ] Prevent provider-native hidden delegation from becoming an untracked substitute for managed workers.

Evidence: Structured decisions are scoped to the owning parent chat and daemon turn. Parent coordination and worker execution use separate native dispatch scopes. Worker display metadata does not confer access to parent-only MCP operations.

Retirement is transactional. Only eligible stopped or unstarted assignments may be retired, and an explanation is required. Retired IDs remain reserved; surviving dependents cannot be bypassed. The scheduler releases obsolete ownership claims without erasing earlier reviewed dependencies.

Claude, Codex and host-level delegation restrictions are implemented. Provider-specific enforcement still requires explicit live verification.

## 8. Model selection and thinking levels

Each Orchestrator has one harness. The parent and workers may use different compatible models within that harness.

- [x] Provide the parent with a filtered catalog of available models and supported thinking levels.
- [x] Reuse `agent-models.ts`, advertised model discovery, Model Ignore settings, and existing thinking-level normalization.
- [x] Allow assignments to inherit the parent model or explicitly request another compatible model.
- [x] Enforce the same harness at the Rust execution boundary.
- [x] Reject unavailable, excluded, or unsupported model configurations before starting a child.
- [x] Let the parent choose an alternative compatible model when a selection fails.
- [x] Never silently switch harnesses.
- [x] Display each child's actual model and thinking level in its chat and task details.
- [x] Preserve the parent's selected model independently of child selections.

Evidence: Native model selection uses a filtered catalog at coordination and dispatch. Each attempt retains its actual assignment configuration. Model replacement does not modify historical attempts.

The inspected native worker displayed its Codex model and thinking level in the assignment details. Runs 314 and 353 confirmed catalog selection and model compatibility regressions.

Different live model choices within one Orchestrator remain an acceptance requirement.

## 9. Subagent conversations

Every worker should have an independently viewable conversation with a concise assignment, its actual model, its current status and a clear route back to the parent.

```text
From Orchestrator

Investigate the notification persistence layer and
identify the database changes required.

6 rules included     3 skills included

─────────────────────────────────────────────────

Assignment report                       ▸ 2 actions

The persistence layer requires ...

← Notification center
Design notification schema                 Reviewed
▸ Assignment details · codex · model · high
```

The child receives full assignment restrictions and prerequisite results internally. Those instructions should not fill the visible chat bubble.

- [x] Create a real persisted chat record for every subagent.
- [x] Stream messages, tool calls, changes, errors, and usage through the existing agent infrastructure.
- [x] Add a breadcrumb linking back to the parent Orchestrator.
- [x] Show the assignment, model, thinking level, worktree, and current status.
- [x] Replace the ordinary child composer with managed-agent controls.
- [ ] Allow users to answer questions and permission requests directly inside child chats.
- [x] Provide Stop and Retry actions.
- [x] Route new freeform instructions through the parent to avoid conflicting assignments.
- [x] Keep retry history and previous attempts accessible.
- [x] Ensure opening a child never interrupts the parent or transfers its execution ownership.
- [x] Resolve historical child links against the saved record and reopen an exact archived match.
- [x] Implement native pending-question and approval retrieval without replacing the coordinator's follower.
- [x] Verify pending interaction restoration and stale-request rejection in automated real-store regressions.
- [x] Store and display the concise worker objective instead of its generated provider instructions.
- [x] Present assignment requirements, acceptance criteria, files, dependencies and worktree information in expandable details.
- [x] Preserve original generated assignment text for inspection in older conversations.
- [x] Provide the same applicable standing rule and skill catalog behavior to parent and worker turns.
- [x] Verify a saved native worker conversation displays its objective, guidance counts, assignment report, model, thinking level and parent link.
- [x] Use consistent managed chat typography for the assignment objective, report and supporting information.
- [x] Separate the worker's incoming assignment from its report with meaningful headings and action disclosures.
- [x] Reinspect the revised worker layout in the native application.
- [ ] Verify pending interaction restoration and stale-request rejection after an actual native reload.

Evidence: Native dispatch constructs the full worker prompt for execution while keeping the user-facing objective separate. Earlier records containing generated prompts are summarized in the transcript without deleting the original text.

The latest inspected desktop child showed **From Orchestrator**, a concise objective, **6 rules included**, **3 skills included**, **Assignment report**, two expandable actions, reviewed status, assignment details and the parent link.

Managed controls use the coordinator-owned native follower. The pending-interaction command retrieves in-memory question and permission waiters only from the authorized window.

Runs 353 and 46 confirmed restoration without preceding live events, cleared-request rejection, duplicate start suppression, late permission rejection, history race handling and background completion.

Pending interactions during actual native execution still require authorized acceptance.

## 10. Parallel execution and resource management

### Proposed initial defaults

| Limit | Value |
|---|---:|
| Shared concurrent worker capacity | 4 |
| Assignments per run | 20 |
| Attempts per assignment | 3 |
| Correction rounds | 2 |
| Parent coordination rounds | 24 |

- [x] Add a bounded scheduler with queued, running, waiting, reviewing, and terminal states.
- [ ] Respect provider concurrency limits and rate-limit responses.
- [x] Apply a shared capacity limit across simultaneous Orchestrators.
- [x] Prioritize ready assignments that unblock other work.
- [x] Avoid duplicate assignments and unnecessary agents for simple requests.
- [x] Pause and explain when a run reaches its configured limits instead of continuing indefinitely.
- [x] Surface elapsed time, worker count, and available usage information.
- [x] Cancel queued work immediately when Stop All is selected.
- [ ] Cooperatively stop running workers and confirm termination before marking the run cancelled.
- [x] Prevent late results from cancelled or superseded attempts from entering integration.
- [x] Preserve historical assignment limits and identities when unnecessary work is retired.
- [x] Distinguish active progress, waiting for user input and settled outcomes in the run card.

Evidence: Shared permits, scheduling constraints, harness-specific cooldown and bounded retries are implemented. `stopping` remains distinct from `stopped`. Confirmed termination is required before individual retry.

Run 314 verified capacity, cooldown, cancellation transitions and retry constraints. Run 46 verified that live rendered runs expose progress and Stop All while settled runs do not present active progress indicators.

The observed five-assignment desktop family establishes multiple real child records but does not independently establish the required period of simultaneous execution.

Provider-specific concurrency, cancellation and rate-limit behavior remain live acceptance checks.

## 11. Git worktree isolation

Each coding assignment receives a separate managed checkout. The parent review and final integration also use isolated checkouts.

Worktrees isolate working files, **not Full Access permissions**.

### Dirty checkout behavior

A dirty destination should not prevent useful parallel work. Workers start from committed HEAD, deliberately excluding uncommitted local edits. The application must never automatically stash, reset, discard, or overwrite those edits.

Automatic promotion waits for a clean destination with the original branch and HEAD.

- [x] Reuse the managed worktree functionality in `agents/swarm/worktree.rs` and `git/worktrees`.
- [x] Separate worktree creation eligibility from final integration eligibility.
- [x] Capture the initial repository, branch, and committed HEAD.
- [x] Create an isolated checkout for every coding assignment.
- [x] Bind each child session to its assigned worktree using existing session checkout validation.
- [x] Keep the parent project identity stable even when a child executes in another directory.
- [x] Start dependent agents from the reviewed commits they require.
- [x] Detect overlapping file ownership before parallel execution and introduce dependencies where necessary.
- [x] Inspect actual file changes against the assignment before accepting results.
- [x] Ensure project tasks execute against the correct worktree rather than the primary checkout.
- [x] Preserve unmerged, conflicted, failed, or modified worktrees for recovery.
- [x] Provide explicit cleanup actions for safely integrated worktrees.
- [x] Release retired ownership claims while preserving earlier reviewed ownership dependencies.
- [x] Exclude retired attempts from automatic integration and integrated-checkout cleanup eligibility.

Evidence: Disposable Git tests in run 314 verified dirty-file exclusion, dependent worktrees, ownership, conflicting changes, retained checkouts and guarded promotion. The original project remains the source of applicable project rules and skills even when execution uses another checkout.

The redesigned worktree disclosure preserves existing recovery actions and displays supporting paths and verification output on demand. Run 45 confirmed that long paths and check details render without introducing horizontal transcript overflow.

Native acceptance still requires deliberate dirty-destination, branch movement, conflict and cleanup scenarios.

## 12. Automatic integration and verification

### Integration pipeline

1. Require explicit review of every necessary assignment.
2. Build a dedicated integration checkout from accepted editing commits.
3. Execute the saved applicable standalone validation tasks.
4. Capture failed-check evidence and request targeted corrections when permitted.
5. Require a newly reviewed corrective editing assignment before fresh verification.
6. Persist successful verification against the exact combined commit.
7. Revalidate authorization, cancellation, check requirements, checkout ownership, branch, cleanliness and HEAD.
8. Fast-forward only to the verified commit.
9. Preserve the integration checkout and explain recovery when promotion cannot proceed.

### Automatic integration requirements

Automatic promotion requires all of the following:

- All required assignments and prerequisites are reviewed.
- No outstanding correction is required.
- Required validation tasks exist and remain supported.
- Check definitions match the captured requirements.
- All combined checks succeed.
- The integration checkout still contains the exact verified commit.
- The destination is clean and retains its original branch and HEAD.
- Authorization remains valid and no cancellation has superseded the work.

- [x] Create a dedicated integration worktree containing the accepted worker commits.
- [x] Reuse existing worktree verification task discovery and execution.
- [x] Determine applicable verification requirements before starting coding assignments.
- [x] Run combined verification against the integration checkout, not the original checkout.
- [x] Create targeted correction assignments when verification fails and retry limits permit.
- [x] Require fresh verification after every correction.
- [x] Automatically fast-forward the destination to the exact verified commit when all conditions pass.
- [x] Block automatic integration when required checks are unavailable or cannot complete.
- [x] Detect a dirty checkout, changed branch, moved HEAD, or merge conflict and preserve the integration result.
- [x] Provide **Retry integration**, **View changes**, and **Open worktree** recovery actions.
- [x] Never automatically push, publish, force-merge, or overwrite unrelated changes.
- [x] Distinguish **Completed and integrated** from **Completed, awaiting integration** in the final response.
- [x] Prevent retirement from bypassing a required corrective editing assignment.
- [x] Recheck that reviewed assignments have reviewed prerequisites before allowing integration.
- [x] Present the integration blocker and immediate recovery action prominently in the run card.
- [x] Keep the integration outcome separate from the model-written Markdown summary.
- [x] Preserve expandable change and verification evidence without presenting completed work as still running.

Evidence: Saved validation definitions are signed and executed from the same captured task values. Duplicate, changed or unsupported checks block promotion. A nonzero check exit is distinguished from an interrupted check. Verification evidence is cleared for each fresh attempt and persisted only after successful completion.

Recovery requires durable verification for the matching commit rather than a matching HEAD or a nonempty check log alone.

Run 314 confirmed the automated Git and verification scenarios. Runs 353 and 46 confirmed the ordering of the blocked explanation and retry action.

The inspected native family displayed five reviewed assignments and **Completed, awaiting integration** because saved validation tasks were missing, unsupported or changed. The latest presentation retained that distinction, with the reviewed count, explanation, retry action and summary visible together.

Its primary checkout remained clean. No retry or integration action was taken during inspection.

Successful native exact-commit promotion and complete recovery scenarios remain unchecked.

## 13. Permissions, authorization, rules and skills

Orchestrator execution is intentionally restricted to Agent mode and Full Access.

Authorization must be explicit, local to the Orchestrator, and independent of ordinary chat settings. It must not override existing hard denials, custom permission policies or applicable Always Ask requirements.

### Project guidance

Both the parent and child conversations should receive applicable guidance from the owning project:

- Standing project rules.
- Conditional rules matching relevant files.
- Valid project skills.
- Enabled library skills.
- Library skills linked to the project.

The catalog supplies the name, description and `SKILL.md` location. Inclusion means the agent is instructed about available skills; it does not establish that every skill was read or used.

- [x] Require explicit authorization before the first Orchestrator execution.
- [x] Scope authorization to the Orchestrator and its managed children.
- [x] Leave ordinary agent settings and existing chats unchanged.
- [x] Enforce Agent mode and Full Access in Rust as well as the frontend.
- [x] Reject creation or execution when the applicable policy forbids Full Access.
- [ ] Preserve existing Always Ask rules, hard denials, question handling, and project rules across supported live harnesses.
- [x] Prevent custom mode specifications, slash commands, or provider changes from overriding the fixed execution contract.
- [x] Restrict orchestration controls to the owning parent and authorized UI actions.
- [x] Ensure ordinary agents cannot claim an Orchestrator identity or launch managed workers through fabricated requests.
- [x] Keep managed approval restoration in memory and restrict it to the owning window.
- [x] Reject late managed permission events for requests already cleared.
- [x] Deliver standing project rules to the parent and its workers through the existing scoped prompt builder.
- [x] Collect conditional rule paths from user goals and instruction updates using the ordinary `rulePaths()` extraction.
- [x] Add relevant declared assignment files when evaluating worker and parent-review rules.
- [x] Resolve valid project skills and enabled or linked library skills from native skill discovery at dispatch.
- [x] Exclude invalid and unlinked disabled library skills from the standing catalog.
- [x] Avoid deriving rule-path context from generated diffs or prerequisite output.
- [x] Preserve concise message text while recording actual rule and skill inclusion names.
- [x] Verify matching and nonmatching rule paths, project skills, linked library skills, disabled skills and history labels in automated tests.
- [x] Verify nonzero rule and skill inclusion counts on both an existing native Codex parent and worker.
- [x] Retain guidance disclosures in the redesigned transcript using the configured chat typography.
- [ ] Revalidate authorization after relevant policy changes or invalidated ownership.
- [ ] Verify conditional guidance behavior and actual skill consumption across Pi, Claude and Codex with representative live assignments.

Evidence: `sessions::skill_catalog()` builds the standing catalog from the actual project and configured skill library. Linked folder identifiers select native entries; they are not treated as arbitrary filesystem paths. `Run::turn_guidance()` combines saved user selectors with relevant assigned files. Guidance bodies are resolved at dispatch.

`remote::ManagedTurn` keeps display text independent from coordination authority. The native daemon receives full provider instructions while conversation storage retains concise messages and inclusion metadata.

Run 314 verified managed guidance selection, label preservation and old checkpoint compatibility. The native parent and worker both displayed six included rules and three included skills in the inspected Codex family before and after the latest presentation changes.

Managed approval restrictions remain enforced at native and frontend boundaries. Managed requests cannot inherit broad approval preferences. Custom Always Ask configuration conservatively prevents automatic verification and promotion where the required interaction cannot be safely handled.

Remaining acceptance includes actual permission dialogs, active policy changes, denial handling and provider-specific enforcement.

## 14. Persistence, background execution, and recovery

The native coordinator remains authoritative independently of the React view. Closing an editor tab is not equivalent to cancelling or archiving a run.

- [x] Maintain orchestration state in the native runtime rather than React component state.
- [x] Persist checkpoints before and after meaningful lifecycle transitions.
- [ ] Reconnect to existing daemon turns using the current running-turn and join mechanisms.
- [ ] Restore parent and child activity after a frontend reload.
- [x] Reconcile interrupted runs against actual daemon state, worktree ownership, and saved commits after an application restart.
- [x] Prevent duplicate worker launches when reconnecting after a lost response.
- [x] Pause for recovery when the coordinator cannot establish whether a previous action completed.
- [x] Resume completed dependencies without rerunning successful assignments unnecessarily.
- [ ] Preserve user drafts, active tabs, focus, and scroll positions during background updates.
- [x] Keep activity scoped to its originating project.
- [x] Require confirmation before archiving or deleting an Orchestrator with active workers.
- [ ] Preserve access to historical child conversations after a run completes across the complete native lifecycle.
- [x] Implement live pending-interaction retrieval for coordinator-owned turns without transferring follower ownership.
- [x] Add bounded cleared-permission tracking alongside existing cleared-question and ended-turn tracking.
- [x] Confirm managed reload regression results after the final interaction-recovery changes.
- [x] Prevent repeated managed start notifications from installing duplicate turn ownership.
- [x] Prevent background completion from duplicating the persisted reply when returning to a project.
- [x] Reconcile a managed prompt arriving while saved history is loading without duplicating the prompt or streamed response.
- [x] Preserve saved rule and skill inclusion metadata during managed history reconciliation.
- [x] Integrate settled run summaries with the existing transcript scroll container and layout effect.
- [x] Verify existing transcript grouping, virtualization and incremental layout regressions after the presentation changes.
- [ ] Confirm an actual webview reload restores pending controls without duplicate transcript events or provider dispatch.
- [ ] Confirm long conversation scroll position is preserved across live completion, project switches and reopening a settled summary.

Evidence: Daemon inactivity is distinguished from unavailability. Recovery rejects incomplete daemon reports, checks managed worktree ownership, preserves reviewed work and pauses uncertain attempts rather than blindly replaying them.

The coordinator's native follower is not replaced to restore frontend controls. The pending-interaction command checks window ownership and returns only live in-memory questions and permission waiters.

Managed completion invalidates only the affected cached chat and releases obsolete background entries when no queued work remains. Managed start and history reads reconcile by turn ID.

Runs 353 and 46 confirmed all applicable real-store regression cases, including the prompt/history race. Run 44 confirmed existing indexed scrolling, measured-layout reuse, grouping and streamed-tail calculations.

Adding the settled summary after the virtualized message list preserves the message index and makes its arrival observable to the transcript layout effect.

The pending interaction, restart and live scrolling acceptance scenarios still require deliberate native execution.

## 15. Failure handling

The Orchestrator should explain failures and provide actionable recovery rather than claiming success for partial or uncertain work.

| Failure | Expected handling |
|---|---|
| Unavailable model | Reject dispatch and permit compatible replacement |
| Failed worker | Retain evidence and allow bounded retry |
| Cancelled worker | Keep required unless explicitly retired |
| Invalid assignment | Reject the staged decision without partial mutation |
| Missing prerequisite | Prevent downstream success |
| Rate limit | Apply bounded harness-level cooldown |
| Failed combined check | Require targeted reviewed correction and fresh verification |
| Missing or changed check | Retain work and block promotion |
| Dirty destination | Defer integration |
| Changed branch or HEAD | Preserve result for manual recovery |
| Merge conflict | Preserve the conflict checkout |
| Interrupted execution | Reconcile before resuming |
| Missing historical conversation | Explain unavailability rather than create a replacement |
| Missing old inclusion metadata | Do not invent rule or skill usage |
| Pending request without turn identity | Do not attribute it to an unrelated assignment |

- [x] Implement explicit recoverable and terminal failure states.
- [x] Propagate dependency failures without incorrectly marking downstream work successful.
- [x] Give the parent enough structured evidence to diagnose failures and revise assignments.
- [x] Retain failed worker transcripts and relevant verification output.
- [x] Provide actionable recovery controls instead of generic error notices.
- [x] Allow the parent to retire an unnecessary stopped assignment and complete unrelated reviewed work.
- [x] Exclude retired work from reviewed totals and report its reason separately.
- [x] Display integration blockers before lengthy assignment and diagnostic details.
- [x] Distinguish failure, blocked integration, active execution and successfully integrated work in the redesigned summary.
- [x] Keep task failures and retirement reasons visible in the appropriate expanded assignment view.
- [ ] Ensure partially completed work is reported honestly in the final summary across realistic live failure scenarios.

Evidence: Native tests verify outstanding dependencies, retirement eligibility and correction requirements. Frontend rendering tests verify partial-result language, exclusion reasons, active-versus-settled progress and blocked integration recovery controls.

The inspected native family correctly distinguished five reviewed assignments from successful integration. It did not claim that the retained changes were integrated.

The latest TypeScript check also exposed nullable turn IDs in pending interaction records. The attention map now ignores requests without a turn ID, and subsequent TypeScript and regression checks passed.

## 16. Proposed code organization

Keep orchestration-specific concerns localized and reuse existing editor, chat, daemon and Git infrastructure.

### Rust

```text
desktop/src-tauri/src/
├── agents.rs
├── agents/
│   ├── chats.rs
│   ├── history.rs
│   ├── host.rs
│   ├── remote.rs
│   ├── orchestrator.rs
│   ├── orchestrator/
│   │   ├── coordinator.rs
│   │   ├── scheduler.rs
│   │   ├── sessions.rs
│   │   ├── tools.rs
│   │   ├── recovery.rs
│   │   └── tests.rs
│   └── swarm/
│       ├── worktree.rs
│       └── verification.rs
├── agent_rules.rs
├── skills.rs
├── daemon/
├── git/worktrees.rs
└── lib.rs
```

### Frontend

```text
desktop/frontend/
├── src/
│   ├── index.css
│   ├── components/
│   │   ├── Agent/
│   │   │   ├── AgentChat.tsx
│   │   │   ├── AgentTranscript.tsx
│   │   │   ├── AgentMarkdown.tsx
│   │   │   ├── AgentComposerToolbar.tsx
│   │   │   └── Orchestrator/
│   │   │       ├── OrchestratorComposer.tsx
│   │   │       ├── OrchestratorRunCard.tsx
│   │   │       └── orchestrator-transcript.ts
│   │   ├── Editor/EditorTabs.tsx
│   │   └── Panels/
│   │       ├── AIHistoryPanel/AIHistoryPanel.tsx
│   │       └── ProjectsPanel/
│   │           ├── ProjectsPanel.tsx
│   │           ├── ProjectChatRow.tsx
│   │           ├── useProjectChats.ts
│   │           └── orchestrator-tree.ts
│   └── lib/
│       ├── orchestrator.ts
│       ├── orchestrator-lifecycle.ts
│       ├── orchestrator.test.mjs
│       ├── agent-client.ts
│       ├── git-client.ts
│       ├── transcript-prompt.ts
│       └── stores/
│           ├── agents.ts
│           └── skills.ts
└── tests/
    ├── orchestrator-transcript.jsx
    └── orchestrator-transcript.mjs
```

### IPC

- [x] Add typed commands for creating, starting, inspecting, recovering, stopping, and retrying Orchestrator runs.
- [x] Add typed commands for worker control and integration recovery.
- [x] Register commands in `desktop/src-tauri/src/lib.rs`.
- [x] Define camelCase contracts in `desktop/types/git.ts`.
- [x] Add frontend wrappers in `desktop/frontend/src/lib/git-client.ts`.
- [x] Implement revisioned orchestration events and snapshot reconciliation.
- [x] Keep ordinary agent transcript streaming on the existing agent event path.
- [x] Add a typed pending-interaction retrieval command to `agent-client.ts`.
- [x] Share the permission-request payload type through `desktop/types/agents.ts` while preserving the existing store export.
- [x] Add typed guidance selectors for managed starts and instruction updates.
- [x] Extend the existing inclusion event to carry managed skill names alongside rule names.

Evidence: The registered native commands are `orchestrator_create`, `orchestrator_snapshot`, `orchestrator_control` and `orchestrator_pending`. The existing managed lifecycle and ordinary streaming paths remain separate.

The managed dispatch scope is constructed natively. Display text alone cannot authorize coordination operations. Guidance selectors are carried through typed IPC and resolved against the owning project's native discovery results.

The latest presentation work reused these contracts without introducing additional native execution APIs.

## 17. Implementation order

### Phase 1 — Creation and persistent hierarchy

- [x] Implement session metadata and Orchestrator creation.
- [x] Add the three launch surfaces.
- [x] Implement the dedicated composer and authorization dialog.
- [x] Render test parent-child session rows in automated component regressions.
- [x] Render test parent-child sessions in the native Projects Panel.
- [x] Render parent-child families in AI History, including archived parents.
- [x] Verify parent and child selection when switching existing native editor tabs.
- [ ] Verify expansion, navigation, persistence, and ordinary chat isolation across the full native interaction matrix.

Evidence: Native screenshots confirmed a five-assignment family in Projects and AI History, including selection changes, alongside ordinary agent chats and an archived family.

### Phase 2 — Real parallel subagents

- [x] Implement the native coordinator and assignment contract.
- [x] Implement parent-only orchestration tools.
- [ ] Launch real persistent child sessions concurrently and verify actual overlapping execution.
- [x] Implement model and thinking-level selection.
- [x] Return structured worker results to the parent.
- [x] Implement live progress, questions, approvals, stop, and retry.
- [x] Implement explicit retirement and replanning for unnecessary stopped assignments.
- [x] Apply project rules and skill catalogs to managed parent and worker turns.
- [x] Separate internal assignment instructions from user-facing transcript messages.

Evidence: Real persisted worker conversations were observed in the running desktop application. The independently controlled concurrency and interaction acceptance requirements remain open.

### Phase 3 — Parallel coding

- [x] Implement managed worker worktrees.
- [x] Implement dependency-aware scheduling and file ownership.
- [x] Capture worker changes and resulting commits.
- [x] Implement parent review and correction assignments.
- [x] Support starting from committed HEAD with local changes present.

Evidence: Native disposable-repository regression coverage passed in run 314. An existing coding family with five reviewed worker assignments was visible in the desktop application.

### Phase 4 — Automatic integration

- [x] Implement the integration worktree and combined verification.
- [x] Implement automatic fast-forward promotion.
- [x] Add conflict, dirty checkout, missing check, and changed-base recovery.
- [x] Display integration results and retained worktrees.
- [x] Exclude retired work from combined commits and require genuine reviewed corrections.
- [x] Improve visibility of blocked integration and recovery controls.

Evidence: Automated verification and exact-commit promotion tests passed. Native presentation was inspected for a blocked result rather than a successful promotion.

### Phase 5 — Reliability and polish

- [ ] Implement and fully verify checkpoint recovery and daemon reconnection.
- [x] Add resource limits, retry policies, and aggregate usage.
- [x] Implement historical assignment-link validation and archive reopening.
- [x] Implement coordinated pending-interaction restoration after frontend reload.
- [x] Verify managed pending-interaction restoration regressions.
- [x] Correct duplicate background transcript restoration and verify project-scoped completion.
- [x] Correct managed prompt/history races and retain actual guidance labels.
- [x] Improve parent and worker conversation readability.
- [x] Implement AI History hierarchy, archived-family grouping and active-tab selection.
- [x] Verify the revised parent, worker and AI History appearance in the native dark-theme application.
- [x] Redesign the transcript around consistent chat typography and clear information hierarchy.
- [x] Redesign settled summaries around outcome, recovery, Markdown results and expandable diagnostics.
- [x] Remove the separate settled-run scrollbar while preserving pinned active controls.
- [x] Add isolated Windows WebView layout and disclosure regression coverage.
- [x] Verify the redesigned settled transcript and summary at two widths and two configured chat text sizes in both theme modes.
- [x] Repeat transcript, chat-switching, grouping and virtualization regression checks.
- [ ] Complete archive, history, search, and project activity integration across remaining native scenarios.
- [ ] Refine and verify accessibility, keyboard navigation, narrow layouts, and themes across the complete application lifecycle.
- [x] Document Orchestrator behavior and its distinction from Swarm.
- [x] Document project guidance and assignment discovery through AI History.

The latest transcript and run-summary improvements are verified within their targeted automated and existing-session desktop scope.

The remaining blockers are provider-specific behavior and broader native acceptance, not an outstanding compilation failure or unexecuted temporary presentation test.

## 18. Verification and acceptance criteria

### Automated coverage

- [x] Test parent-child session serialization and compatibility with old chat records.
- [x] Test dependency ordering, concurrency limits, circular dependencies, and duplicate requests.
- [x] Test harness enforcement, ignored models, and unsupported thinking levels.
- [x] Test authorization boundaries and ordinary chat permission isolation.
- [x] Test child cancellation, retry, delayed results, and parent cancellation.
- [x] Test independent worktrees, dependent worktrees, and conflicting changes.
- [x] Test integration with clean, dirty, moved, and switched destination branches.
- [x] Test failed checks and missing verification tasks.
- [x] Test restart recovery and duplicate dispatch prevention.
- [x] Test merged-project and harness-specific hierarchy isolation.
- [x] Test rendered parent-child arrow navigation, accessible levels and rename preservation.
- [x] Test exact-record archived conversation reopening and deleted-record rejection.
- [x] Test explicit retirement, replacement ownership, retired dependency rejection and correction protection.
- [x] Test rendered partial-result and retired-assignment reporting.
- [x] Run **TS Check**, **Cargo Check**, and relevant frontend and Rust regression suites.
- [x] Add regression cases for managed pending-request restoration and cleared-request races.
- [x] Confirm both managed reload regressions execute successfully.
- [x] Confirm fresh frontend and Rust regression results after the final managed interaction changes.
- [x] Verify duplicate managed starts do not create a second frontend owner.
- [x] Verify background completion restores a persisted reply exactly once after switching projects.
- [x] Verify late managed permission events cannot restore an already-cleared request.
- [x] Test project skill selection, enabled and linked library skills, disabled exclusions and conditional rules for parent and worker turns.
- [x] Test managed inclusion metadata and backward-compatible guidance checkpoint loading.
- [x] Test AI History family grouping, child-only search context, archived parents and shared timeline buckets.
- [x] Test readable legacy assignments and structured coordinator fallback messages without changing plain replies.
- [x] Test collapsed previous runs and immediately visible blocked integration controls.
- [x] Test concurrent prompt/history loading without duplicated messages or lost guidance metadata.
- [x] Run neighboring history search, API chronology and ordinary transcript prompt regressions.
- [x] Test Markdown summary rendering, including lists, emphasis and inline code.
- [x] Test that live progress and Stop All are absent from settled run cards.
- [x] Test that active run cards retain progress and worker controls.
- [x] Test that the settled run summary renders inside the conversation scroll container.
- [x] Test consistent managed font size and line height using the real UI stylesheet.
- [x] Test long filenames and worktree paths against horizontal transcript overflow.
- [x] Test assignment, change, check and goal disclosure interaction and focus preservation.
- [x] Test assignment navigation from the redesigned summary.
- [x] Exercise eight native Windows WebView presentation configurations.
- [x] Repeat transcript grouping, incremental layout, search-offset and virtualization regressions.
- [x] Confirm final approved temporary regression requests completed rather than relying on earlier runs.

### Confirmed results

#### Latest presentation scope

| Task | Confirmed run | Result |
|---|---:|---|
| TS Check | 24 | Passed, including UI encoding |
| Orchestrator transcript rendering and chat regressions | 46 | 41 passed |
| Chat summary, virtualization and code labels | 44 | 12 passed |
| Transcript grouping and virtualization with TS resolution | 43 | 8 passed, included in run 44 |
| Orchestrator native transcript layout | 45 | Passed, eight layout configurations |
| Git whitespace and conflict checks | Latest working tree | Passed |

**53 distinct frontend regression tests passed for the latest presentation changes.** The native layout fixture and UI encoding check are separate.

The Windows WebView layout matrix:

| Mode | Width | Chat text | Result |
|---|---:|---:|---|
| Light | 320px | 12px | Passed |
| Light | 320px | 18px | Passed |
| Light | 768px | 12px | Passed |
| Light | 768px | 18px | Passed |
| Dark | 320px | 12px | Passed |
| Dark | 320px | 18px | Passed |
| Dark | 768px | 12px | Passed |
| Dark | 768px | 18px | Passed |

The fixture used a configured line height of 1.7 and verified computed typography on rendered messages, headings, code, summary controls and phase status.

It used the real React transcript, run card and Tailwind styles in a disposable Windows WebView profile. It did not invoke a provider, authorize an Orchestrator or modify the test project's repository.

#### Previous broader implementation checkpoint

| Task | Confirmed run | Result |
|---|---:|---|
| TS Check | 351 | Passed |
| Cargo Check | 311 | Passed, existing dead-code warnings |
| Orchestrator and managed approval tests | 314 | 31 passed |
| Orchestrator archive and chat tests | 353 | 79 passed |
| Orchestrator neighboring history search | 340 | 11 passed |

**121 distinct targeted regression tests passed at the previous broader checkpoint.**

Do not combine the previous and current test totals without deduplicating overlapping suites.

Earlier results and resolved failures:

- Native run 226 passed 30 tests at the earlier checkpoint.
- Frontend run 236 passed 76 tests at the earlier checkpoint.
- Focused managed reload run 235 passed all three cases, already included in the earlier frontend total.
- The missing `isLegacyNoteSession` mock exposed by runs 227 and 228 was corrected.
- Intermediate native runs 298 and 300 exposed a local server-list variable shadowing the new managed dispatch parameter. The naming collision was corrected. Subsequent runs 311 and 314 passed.
- Frontend runs 339, 350 and 353 each passed the expanded 79-test suite as additional presentation and selection changes were verified.
- TypeScript runs 332, 346 and 351 passed after the corresponding frontend updates.
- The first new presentation regression exposed the previous plain-text summary behavior.
- An intermediate transcript-performance invocation could not resolve the extensionless `./code-mode` TypeScript import under Node. Runs 43 and 44 resolved the test loading issue using the existing TypeScript resolution approach.
- Intermediate TS Check run 17 identified nullable turn IDs in assignment attention tracking. The implementation now checks turn identity before adding pending requests, and run 24 passed.
- The latest temporary test requests initially timed out at the MCP layer before task registration. Following the user's approval, fresh runs 43, 44, 45 and 46 registered and completed successfully.
- The native layout test completed despite existing Rust dead-code and default-window-icon warnings. No native layout assertion failed.

Relevant regression commands:

```text
pnpm ts:check

cargo check

cargo test --manifest-path desktop/src-tauri/Cargo.toml --lib -- agents::orchestrator agents::host::tests agents::swarm::worktree::tests

node --test desktop/frontend/src/lib/orchestrator.test.mjs desktop/frontend/src/lib/project-chat-visibility.test.mjs desktop/frontend/src/lib/agent-models.test.mjs desktop/frontend/src/lib/saved-chats.test.mjs desktop/frontend/src/lib/performance/chat-switch.test.mjs

node --test desktop/frontend/src/lib/agent-history-search.test.mjs desktop/frontend/src/lib/transcript-prompt.test.mjs

node --test desktop/frontend/src/lib/orchestrator.test.mjs desktop/frontend/src/lib/transcript-prompt.test.mjs desktop/frontend/src/lib/performance/chat-switch.test.mjs

node --import ./desktop/frontend/src/lib/code-mode.test.mjs ./desktop/frontend/src/lib/performance/transcript-performance.test.mjs

node desktop/frontend/tests/orchestrator-transcript.mjs

git diff --check
git diff --cached --check
git ls-files --unmerged
```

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
- [ ] Inspect the actual native UI using the ce-ade debug feedback MCP in light and dark themes, including narrow panel layouts, across the full interaction matrix.
- [x] Inspect an existing native Orchestrator parent and its reviewed assignments in the Projects Panel.
- [x] Inspect the native AI History hierarchy with five indented child conversations and a separate archived family.
- [x] Confirm an inspected parent and child show included project rules and skills.
- [x] Confirm concise parent updates and worker objectives in saved native conversations.
- [x] Confirm the integration blocker, reviewed count and retry action are visible together.
- [x] Confirm switching existing parent and worker editor tabs updates the selected AI History row.
- [x] Inspect the redesigned parent transcript and settled summary in a narrow native editor.
- [x] Inspect the redesigned assignment transcript in the native desktop application.
- [x] Confirm the observed settled run uses a single conversation scrollback.
- [x] Verify eight light/dark, width and text-size configurations in an isolated native Windows WebView.
- [x] Confirm the redesigned disclosure controls can expand and collapse, retain focus and navigate to the supplied assignment in the isolated native fixture.
- [ ] Confirm a genuine live run transitions to the settled inline summary without losing scroll position, keyboard focus or interaction controls.

### Additional acceptance checks

- [ ] Confirm explanatory disabled behavior for all three creation surfaces in an unavailable runtime or harness configuration.
- [ ] Verify native project navigation, keyboard selection, manual ordering, search and context menus across grouped, flat and merged layouts.
- [ ] Verify native AI History expand/collapse, keyboard navigation, provider-grouped layout, child-only search, virtualization and archived-family reopening.
- [ ] Verify parent instructions, task revisions, cancellation and model replacement during active parallel execution.
- [ ] Verify that unnecessary stopped assignments can be replanned without blocking unrelated successful work in a live run.
- [ ] Verify Always Ask behavior, hard denials, project rules and individual approvals on the supported harnesses.
- [ ] Verify conditional rules and applicable project and library skills with representative live parent and worker assignments across supported harnesses.
- [ ] Verify failed combined checks produce targeted repairs, fresh verification and accurate summaries.
- [ ] Verify dirty-destination, missing-check, moved-HEAD, changed-branch and conflict-specific recovery controls.
- [ ] Verify archive and deletion dismissal, confirmed termination, historical access and retained worktrees.
- [ ] Verify frontend reload and daemon reconnection without duplicate transcript events or worker dispatch.
- [ ] Verify a pending question and permission request survive frontend reload without duplicating the original controls.
- [ ] Verify cleared, answered and superseded requests do not return after delayed restoration in the native application.
- [ ] Verify a completed background worker's reply appears exactly once after returning to its project in the native application.
- [ ] Investigate the observed Tauri callback warnings during reload and establish whether they affect managed turns.
- [ ] Verify pinned active controls, pending-input indicators and Stop All remain accessible with many running assignments in a short native editor.
- [ ] Verify multiple completed runs, previous-run expansion and historical navigation with real saved multi-run conversations.
- [ ] Verify long transcript scrolling, jump-to-latest behavior, active-to-settled transitions and reopening with the user's configured chat appearance.
- [ ] Verify full keyboard and assistive-technology behavior for live questions, approvals, run updates and recovery controls.

### Native evidence

Earlier verification:

- Reused `Run Dev Hidden` run 1 while the visible development task was inactive.
- Confirmed the debug application rebuilt successfully and inspected the existing Projects Panel.
- Confirmed `editor-tab-orchestrator-g1` was an enabled, visible New Orchestrator menu item with the dedicated icon and expected placement.
- Idle frontend reload reproduced Tauri missing-callback warnings, establishing that those warnings are not exclusive to managed execution.

Previous implementation checkpoint:

- Reused `Run Dev` run 242; the hidden development task was stopped at that point.
- Confirmed the debug application was ready with PID 44036 and ce-ade version 1.0.175.
- Confirmed `ce-ade-test-project` was clean on `main` during inspection.
- Used the native debug feedback interface, exact visible element IDs and targeted screenshots.
- Observed an existing Codex Orchestrator and its real worker conversations without initiating the run.
- Confirmed five worker conversations appeared underneath the active Orchestrator, with another archived family separately grouped.
- Confirmed the parent and inspected child each displayed six included rules and three included skills.
- Confirmed the child showed its actual objective, assignment report, reviewed state, model, thinking level and parent link.
- Confirmed the parent showed five of five assignments reviewed while separately reporting that integration was blocked.
- Confirmed the blocked validation explanation and Retry integration action became visible above the worker list following the presentation change.
- Reproduced stale History selection when activating the existing parent tab from a worker. Corrected the selection source to prefer the active editor chat.
- Rechecked both existing tabs in the native application and confirmed the correct History selection followed each.
- Restored the original file tab.

Latest transcript and summary verification:

- Reused shared `Run Dev Hidden` run 8; no duplicate development service was started.
- Confirmed the debug application was ready on profile `dev`, PID 43396, version 1.0.175.
- Confirmed the active `ce-ade-test-project` checkout was clean on `main`.
- Used restricted existing-tab navigation and confirmed exact visible IDs before targeted screenshots.
- Inspected the Codex parent in the constrained central editor with both side panels open.
- Confirmed the goal and guidance labels appeared above two visually distinct Orchestrator updates.
- Confirmed review progress was presented as a historical checkpoint rather than current progress.
- Confirmed action-count disclosures appeared alongside their update headings.
- Confirmed the retained integration result, five-of-five reviewed count and Retry integration control were visible together.
- Confirmed the final run summary used the conversation typography without a separate results scrollbar.
- Confirmed the assignment, changes, worktree/check and goal disclosures were organized into a responsive two-column layout in the inspected editor.
- Confirmed token usage appeared as supporting information below the main result.
- Inspected the existing worker conversation and confirmed the objective, report, two actions, guidance labels, reviewed status, compact details and parent link.
- Restored `file:hello-world-1.md@g1` after the latest inspection. The existing tab reported the file was not present in the primary checkout.
- Rechecked the workspace and confirmed no staged, unstaged or untracked changes were present in the test repository.
- No new provider requests, broad approvals, Orchestrator Full Access confirmations, retry actions, checkout cleanup or promotion actions were performed.
- The user approved local regression and native layout tests only.
- Development console inspections continued to show intermittent Tauri missing-callback warnings. The observed native UI remained usable, but the effect on pending managed interactions still requires dedicated acceptance.

### Blockers and next actions

**Automated verification:** Resolved for the current presentation scope. Runs 24, 44, 45 and 46 passed. Run 43 independently confirmed the eight transcript layout and grouping cases included in run 44. The latest scope includes 53 distinct frontend regressions and an isolated native layout test covering eight configurations.

**Native presentation:** The parent, worker, guidance inclusion labels, chronological History hierarchy, archived family presentation, blocked integration layout, active-tab selection, consistent managed typography and redesigned inline run summary have been inspected successfully.

**Remaining native acceptance blocker:** The available debug interface supports inspection and restricted navigation rather than arbitrary interactive operations. Remaining live scenarios require authorized interactive access to a disposable Git fixture, explicit Full Access confirmation and a supported live provider.

The user previously requested that live acceptance remain unchecked. Existing-session observations and isolated native fixtures are recorded separately from unperformed live acceptance actions.

### Manual acceptance sequence

1. **Prepare an isolated test fixture.**
   - Use a disposable Git repository with a committed baseline.
   - Include independent modules that can be inspected and edited separately.
   - Provide at least one supported standalone validation task.
   - Include a standing project rule, a file-specific conditional rule, a valid project skill, an enabled library skill and a project-linked library skill.
   - Record the original branch, HEAD and working-tree status.
   - Use a supported installed and enabled harness.
   - Remember that Git worktrees isolate files, not Full Access permissions.

2. **Verify creation and ordinary chat isolation.**
   - Create an Orchestrator through the project context menu.
   - Repeat through the Command Palette.
   - Repeat through the New tab dropdown.
   - Confirm the correct project and editor group for each.
   - Verify the empty state, dedicated icon, harness selection and fixed execution indicators.
   - Dismiss the Full Access confirmation once and verify nothing starts.
   - Check that existing ordinary chat settings are unchanged.

3. **Run a parallel investigation.**
   - Explicitly authorize the disposable Orchestrator run.
   - Use a goal such as:

     > Investigate this repository using three independent agents in parallel. Have one examine the application architecture, one examine the automated tests, and one examine configuration and build tooling. Do not modify files. Review their findings and provide a consolidated report.

   - Confirm at least three actual worker chats overlap in execution.
   - Confirm workers use supported model and thinking-level selections.
   - Open each worker transcript while it is running.
   - Expand included rule and skill controls in the parent and workers.
   - Confirm applicable conditional rules are selected for relevant files.
   - Confirm applicable skills can be read and used from the assigned checkout.
   - Confirm the parent reviews results rather than declaring success solely from worker completion.

4. **Verify hierarchy and interaction.**
   - Expand and collapse the family while work is active.
   - Check project activity totals and parent attention indicators.
   - Exercise grouped, flat and merged Projects Panel layouts.
   - Exercise chronological and provider-grouped AI History layouts.
   - Search for an individual worker and confirm its parent remains visible.
   - Verify unrelated conversations remain available and child rows are not duplicated.
   - Exercise keyboard navigation, Find, manual ordering, context menus and focus.
   - Trigger a child question and an individual permission request.
   - Confirm the correct parent and child indicate that attention is required.
   - Confirm pending-input counts match the assignments requiring attention.
   - Stop and retry a worker, then inspect its previous attempt.
   - Send additional instructions through the parent.
   - Cancel and explicitly retire an unnecessary assignment, then confirm unrelated work can finish without falsely counting the retired task as reviewed.

5. **Verify project switching and reload.**
   - Switch projects while several workers are running.
   - Confirm the foreground project does not receive another project's transcript events.
   - Allow a background worker to finish.
   - Return to the original project and confirm its saved reply appears exactly once.
   - Close and reopen the parent tab without stopping the run.
   - Reload with a pending question and approval.
   - Confirm one control per live request, no additional provider dispatch and no duplicate transcript entries.
   - Confirm rule and skill inclusion lists remain attached to the correct messages.
   - Answer or clear the requests and reload again.
   - Confirm stale or superseded controls do not return.
   - Inspect native console callback warnings and correlate them with actual event or interaction loss.
   - Verify scroll position and drafts survive navigation while active run details update.

6. **Verify parallel coding and automatic integration.**
   - Use a goal requiring independent edits to several modules and a dependent integration change.
   - Confirm each worker has its own worktree.
   - Confirm prerequisite assignments are reviewed before dependent work begins.
   - Confirm combined checks execute in the integration worktree.
   - Compare the final destination HEAD with the exact verified commit.
   - Confirm no force merge, automatic push or publication occurs.
   - Confirm successful completion moves the final card into the conversation.
   - Confirm the settled card reports the verified commit and successful integration separately from the model's summary.

7. **Verify integration blockers and repairs.**
   - Repeat with a disposable uncommitted local edit and confirm it remains untouched.
   - Exercise a conflicting change and inspect the retained conflict checkout.
   - Exercise a changed destination branch and moved HEAD.
   - Remove or change a required validator and confirm automatic promotion stops.
   - Trigger a combined verification failure.
   - Confirm a targeted correction assignment is created and reviewed.
   - Confirm fresh combined verification occurs before promotion.
   - Verify partial summaries, retained worktrees, visible recovery actions and explicit cleanup eligibility.
   - Confirm the blocker and relevant recovery control remain visible before optional assignments, changes and verification details.

8. **Verify recovery and lifecycle behavior.**
   - Exercise individual cancellation and Stop All during active execution.
   - Confirm stopping is not presented as confirmed termination.
   - Test daemon reconnection and application restart.
   - Confirm no duplicate worker launches, provider prompts or integration attempts.
   - Confirm uncertain attempts pause for reconciliation rather than automatic replay.
   - Exercise archive and deletion dismissal, confirmed termination, renamed conversations, orphaned records and History reopening.
   - Confirm archived parents retain access to their original assignment transcripts.
   - Confirm reviewed dependencies and previous attempt transcripts survive recovery.
   - Complete a second run in the same Orchestrator and verify older results remain accessible under Previous runs.

9. **Verify provider compatibility and presentation.**
   - Repeat relevant interaction, delegation, guidance and policy checks with Pi, Claude and Codex.
   - Exercise provider-specific rate limits and unavailable model behavior.
   - Confirm Always Ask rules, hard denials and runtime policy changes remain effective.
   - Confirm parent and worker prompt guidance is applicable to the owning project rather than another selected project.
   - Verify light and dark themes, narrow layouts, accessible labels, keyboard focus, draft preservation and scroll restoration.
   - Change the configured chat font size and line height during a conversation.
   - Confirm goals, updates, assignment reports, guidance labels and run summaries remain consistent.
   - Verify active controls remain accessible in a short editor with many assignments.
   - Scroll away from the newest messages before completion and verify the transition does not unexpectedly discard the reading position.
   - Verify jump-to-latest, action disclosures, summary details and older run navigation with a long conversation.

10. **Resolve observed defects and close verification.**
    - Record native acceptance evidence against each remaining checkbox.
    - Correct any observed implementation or reliability failures.
    - Repeat affected automated and native checks.
    - Complete the plan only when all required acceptance criteria are genuinely satisfied.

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

The core implementation, previous 121-test broader checkpoint, latest 53 distinct frontend regressions, eight native presentation configurations and existing-session desktop observations are confirmed.

The plan remains active until the outstanding provider-specific reliability and native acceptance checks have been resolved.