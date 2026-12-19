# Responsiveness

Open **View → Usage** to inspect CPU, memory, frame stalls, main-thread long tasks,
WebGL renderer information, and recent typing/tab/project timing samples.
The p95 timings cover the latest 120 completed interactions. They estimate the
time from an application handler to a paint opportunity, not physical display
latency. Project timing ends when the shell commits, before files/indexes finish.
GPU engine utilization and WebGL renderer information do not establish whether
the WebView2 compositor is hardware accelerated. The app reports an environment
`--disable-gpu` flag but does not force graphics-driver overrides.

## Resource limits

- Hidden cached chat tabs use React Activity to suspend effects and subscriptions.
- Restored file tabs load when activated. Clean Monaco models from the current
  and previous project can remain cached; inactive retained text is limited to
  four million UTF-16 code units. Dirty models are not retained across a confirmed
  project departure. Returning files are checked against disk.
- Language servers from the immediately previous project have a 15-second grace
  period. Older projects are stopped immediately.
- Completed chat snapshots retain at most four eligible sessions per cached
  project, 200 items per session, and two projects for up to 30 seconds. They are
  displayed immediately and refreshed from history. This is an item-count limit,
  not a byte limit; large attachments/tool results can consume more memory.
- Project index walks are serialized per root and canceled when invalidated.
  Multi-project startup uses two indexing workers. Watch lifetimes are serialized
  so a late cleanup cannot remove a newly acquired watch.
- Background UI work yields during keyboard/pointer activity, with a one-second
  deadline to avoid starvation.

## Verification

Run the **Typescript Check** task and `node --test scripts/performance.test.mjs`.
The regression suite checks input scheduling, watch lifetime races, timing bounds,
model reuse/eviction, discarded edits, and stale file-read errors.
Native index cancellation tests are in `src-tauri/src/index.rs`.

Use the **Run Dev** task and the ce-ade MCP tools to inspect the actual debug app.
After changes to hook structure, verify a fresh app load; hot reload can retain
the previous hook layout. Do not benchmark the Vite page as a desktop substitute.

Compare the same workload before and after, separately in debug and release:

1. Type into short and long drafts, including mentions, paste, undo, and IME input.
2. Switch among file/chat tabs while an agent streams; verify draft, scroll, and
   caret preservation, especially after visiting more than three chats.
3. Switch A → B → A quickly, then visit a third project; check disk changes,
   unsaved-change prompts, language-server recovery, and memory stabilization.
4. Add/remove directories and change ignore rules; manually rebuild the index
   and check mention/search freshness.

Suggested targets are p95 typing under 50 ms, warm tabs under 100 ms, and project
shells under 200 ms. These are goals to measure on representative hardware, not
guaranteed speedups. Interactive IME/caret behavior requires desktop testing.
