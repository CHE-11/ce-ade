# Performance measurements

## Transcript search during streaming

Run `node frontend/src/lib/performance/transcript-search.bench.mjs` from the project root. The benchmark warms both paths and alternates their order across nine measured rounds. Each round updates the final message 500 times with 1,800 immutable history items. The query stays fixed. Each implementation must produce 45,250 total matching rows.

| Path | Median per 500 updates | Range |
|---|---:|---:|
| Existing row text cache with full matching | 242.13 ms | 230.88–250.98 ms |
| Reuse matches before the first changed row | 3.35 ms | 2.25–9.19 ms |

The median reduction was 98.6%. This includes transcript copying and indexing in Node. It excludes DOM highlights, React commits and presentation. Changing the query or case mode still requires a fresh match pass. Measure those costs before introducing a worker.

## Earlier isolated results

| Workload | Before | After |
|---|---:|---:|
| Mention ranking | 20.02 ms | 4.22 ms |
| Transcript indexing | 19.36 ms | 17.09 ms |

These historical results come from earlier runs. No comparable pre-redesign release trace has been established.

## Capturing a representative trace

With profiling enabled for the test build, call `window.ceAdeReset(131072)` immediately before the workload. Read `window.ceAdeSummary(hz)` with the actual display refresh rate and `window.ceAdeStalls(50, 5000, 500)` after the workload. Retain the raw timing samples from `window.ceAdeProfile()` for correlation. Use the debug app under test and the project's permitted inspection tools.

Check the measured span and overwritten sample count. If samples were overwritten, repeat with a larger capacity up to 262,144 samples or capture shorter consecutive windows and merge raw samples before calculating percentiles. A frame callback followed by a timer estimates frontend responsiveness. Use independent presentation traces for input-to-display latency and the Zed comparison.

For each build capture 120 seconds each of empty, light, normal, heavy, extreme, streaming, terminal, large workspace and mixed activity. Follow with 30 minutes of tab churn. Record idle-tab scaling at 1, 5, 15, 30 and 50 tabs. Include CPU, memory, refresh rate, workload, sample counts and outliers. No application-wide acceptance target is verified yet.
