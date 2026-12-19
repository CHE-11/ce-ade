# Low-latency redesign handoff

## Implemented in this pass

- Task events carry native run IDs. UI state ignores obsolete native runs and log reads. Startup distinguishes reservation from process registration. Native logs use a bounded deque.
- Each mounted agent transcript caches one search result and invalidates the changed suffix across commits. Query changes and unrelated snapshots use full matching.
- Opt-in profiling supports reset, bounded trace sizing, overwrite counts, trace span and p50 alongside p95 and p99.
- The frontend regression selection rose from 81 to 85 passing tests. See [benchmark results](benchmark-results.md).

## Critical work

1. Verify the native changes with Rust tests and a rebuilt host. The installed task bridge reported Run Dev 2 and Typescript Check 4 active with empty logs. Their terminal IDs alone do not confirm process startup. Check those runs before launching anything. The root cause remains open.
2. Confirm full TypeScript completion and dev-profile readiness. Inspect app status, workspace, UI tree and console. Test task output with the terminal panel closed, repeated launches, late events, cancellation and project changes.
3. Capture continuous typing traces, identify the five-second stall and quantify inactive-tab scaling. Correlate IPC, GC, React, background jobs and actual presentation.
4. Profile query changes, visible highlighting, Markdown and tool updates. Verify simultaneous streaming, render isolation and scheduler fairness. Keep lossless completion and approval delivery.
5. Separate PTY lifetime from TerminalView teardown. Validate alternate screens, hidden output, split panes, drafts, attachments and undo history.

## Remaining validation and optimization

6. Verify nested watcher registrations, overflow recovery, targeted Git refreshes and persistence. Profile native commands before migrating expensive work.
7. Finish model and LSP budgets, safe browser suspension, DOM virtualization and development snapshot work. Verify focus, drag, rename and accessibility.
8. Measure retained callbacks and memory after tab churn. Complete the development and release matrix, then compare equivalent workloads with Zed. Gate technology changes on measured gaps.
