# Workbench latency checks

The December 14 debug capture had four agent tabs and a settings tab. Before the palette change, the long animation frame observer repeatedly attributed 580–1,048 ms of script time to theme.ts at roughly five to six second intervals. In a 264-second capture after the change there were three palette requests and one application. No recurring theme stall appeared. A separate 59 ms React frame occurred after startup. This was an observation of the open debug window with no recorded typing samples.

## Reproduction

Run the existing Run Dev task and confirm the dev profile finished. Inspect workspace.performance through the ce-ade MCP. Compare theme.requests and theme.applications with slowFrames. Change color mode, switch back, and edit the custom stylesheet to confirm intentional changes still update the editors. Repeatedly applying identical colors should not increase applications.

For detailed timings set localStorage.setItem("ce-ade.profile", "1") in the app devtools and reload. Use window.ceAdeProfile() to retrieve the latest 16,384 samples. Remove the flag and reload to disable collection. The times use the WebView performance clock. Queue delay starts at the input event timestamp. afterFrame is a scheduling estimate. Measure actual presentation externally for comparisons across applications. React durations require a profiling-capable build. IPC times include queueing and response handling.

## Regression tests

With profiling enabled, run `window.ceAdeStalls(50, 5000, 500)` to inspect the latest 120 frame intervals of at least 50 ms. The report lists overlapping operations and the longest chains of three or more stalls spaced 5,000 ± 500 ms apart. The frame entry includes stalls without any recorded operations. Adjust the three arguments in milliseconds for other thresholds and periods. Overlap alone cannot establish causality, especially for asynchronous IPC. Check the detailed trace before attributing a delay.

Run from the repository root.

```powershell
node --test scripts/performance.test.mjs desktop/frontend/src/lib/performance/latency.test.mjs
node desktop/frontend/src/lib/performance/transcript.bench.mjs
```

The benchmark compares 3,000 updates to a 1,802-item transcript and asserts equality with full regrouping after each trial. On the development machine, the five-trial median was 78.22 ms for full grouping and 14.29 ms for incremental grouping. This excludes rendering, IPC and Markdown.

## Release validation still required

Use the same repository, hardware, display refresh rate and input workload for both editors. Capture at least 120 seconds per workload with 1, 5, 15 and 50 files. Record p95 and p99 input latency, switch latency, missed frames, process tree CPU and memory. Compare one and thirty idle tabs and run a thirty-minute open/close cycle. Separately exercise background agent streams, continuous terminal output, pending approvals and split panes. Check drafts, attachments, undo, scroll restoration and browser navigation across switches. No release or Zed measurements are recorded yet.

## Transcript layout and profiling

Run the extended tests with Node's TypeScript stripping enabled (available by default in recent Node versions).

```powershell
node --test scripts/performance.test.mjs desktop/frontend/src/lib/performance/*.test.mjs desktop/frontend/src/lib/agent-*.test.mjs
node desktop/frontend/src/lib/performance/transcript.bench.mjs
```

The scrolling trial queries 3,000 viewports in a precomputed 10,000-row layout. On December 14, the five-trial median was 66.44 ms for linear scanning and 0.91 ms for indexed lookup. Both paths produced the same checksums. The trial excludes initial construction, changes to measured heights, DOM rendering, Markdown, and presentation. A separate test checks the exact window edges and padding, and limits height reads for two changed blocks to 128 rows.

With profiling enabled, call `window.ceAdeSummary(144)` using the actual display refresh rate in Hz. It calculates sample counts, p95, p99 and maxima in milliseconds from the retained timeline. Missed frames are estimates from visible requestAnimationFrame intervals. Long-task counts depend on WebView support. The summary includes current mounted and visible component counts for agent, code, terminal and browser views. A missing count means zero. Counts track React views only. Native WebViews and terminal processes may outlive them.

The ring can wrap during a long test. Check the first and last timestamps in `window.ceAdeProfile()` before interpreting results. Record external presentation times separately. The profiler's own animation loop affects idle CPU measurements, so disable it for idle comparisons.
