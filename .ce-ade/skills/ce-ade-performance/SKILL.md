---
enabled: true
name: ce-ade-performance
description: Investigate performance in ce-ade itself. Use for slow project switches, typing lag, growing memory use, terminal backlog, lingering processes or measuring whether a ce-ade change caused a regression.
metadata:
  ce-ade-origin: user
---

# Measure ce-ade responsiveness

## Define the comparison

Read `docs/performance.md`, `docs/performance/benchmark-results.md` and `docs/performance/remaining-work.md` where available. Check `docs/runtime-process-lifecycle.md` for process ownership. Treat prior results as context. Record the current revision, build mode, machine, project size, open tabs, background tasks and cache state.

Choose one repeatable action, the completion signal and a correctness check before optimizing. For example, switch A to B and back with the same files open. Measure until input is usable and confirm the cursor and unsaved contents still belong to A. Separate cold startup from warm repetitions. Capture a baseline with available instrumentation and record sample count and units.

## Isolate the cause

| Symptom | Evidence to collect |
| --- | --- |
| Typing or scrolling stalls | Interaction latency, render counts, repeated layout work and long tasks during a fixed input sequence. |
| Slow project switch | File reads, index activity, duplicate native requests, cache hits and work from the previous project. |
| Memory or idle CPU grows | Compare listeners, subscriptions, timers, polling, watchers and owned child processes before opening and after repeated close and settle cycles. |
| Terminal lag | Replay the same output volume and check frame work, backlog, byte order and readiness detection. |

Trace the dominant cost to a call site. Check acquire, release, cancellation and rapid reacquisition paths. Distinguish bounded caches from growth that continues after cleanup. Leave unrelated processes running. If measurement is unavailable, give the exact reproduction and missing signal and label the cause hypothetical.

## Change and verify

When authorized, change one factor and repeat the same workload under matched conditions. Check the current verification instructions in docs/performance.md, including the **Typescript Check** task and `node --test scripts/performance.test.mjs`. Inspect the relevant watcher, model, terminal or input-deferral cases and extend coverage for new failure modes. Check that deferred work eventually runs and cancellation prevents stale updates.

Report baseline and candidate values, sample counts, spread, absolute change and tradeoffs. Use the median for repeated timings and tail percentiles only with adequate observations. Flag noise and mismatched conditions. Passing functional tests alone cannot establish a speedup. Claim improvement only with comparable measurements and describe any remaining correctness risk.

## Example prompts

- Investigate why ce-ade gets slower after several hours.
- Find out why switching between large projects in ce-ade is sluggish.
- Check whether this ce-ade change introduces a performance regression.
