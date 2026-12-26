import assert from "node:assert/strict";
import test from "node:test";
import { buildLayout, layoutBlock, rowOffset, visibleRange } from "../transcript-layout.ts";
import { startupWarning, copyForTextBatch, finalReplyIndex, savedFinalReply, groupTranscript, indexTranscript, transcriptWindow, transcriptOffset, activitySummary } from "../agent-transcript-rows.ts";

test("failed MCP startup is a system warning between real tool calls", () => {
  const tool = { kind: "tool", turnId: "turn", title: "Read", status: "completed", id: "read" };
  const startup = { ...tool, id: "startup", title: "mcp__ce-ade__startup", status: "failed" };
  const rows = groupTranscript([tool, startup, { ...tool, id: "edit" }]);
  assert.deepEqual(rows.map(row => row.kind), ["activity", "item", "activity"]);
  const saved = groupTranscript([
    { kind: "user", id: "greeting", turnId: "history" },
    { ...startup, turnId: "history" },
    { kind: "message", id: "reply", text: "Hello", turnId: "history" },
  ]);
  assert.deepEqual(saved.map(row => row.kind), ["item", "item", "run"]);
  assert.equal(saved[2].detailCount, 0);
  assert.match(startupWarning(startup), /ce-ade/);
  assert.equal(startupWarning({ ...startup, title: "mcp__ce-ade__workspace" }), null);
  assert.equal(startupWarning({ ...startup, status: "completed" }), null);
});

test("completion waits for a reply after the last action from this turn", () => {
  const live = [
    { kind: "user", id: "u", turnId: "t", text: "Fix" },
    { kind: "message", turnId: "t", text: "Checking" },
    { kind: "tool", turnId: "t", id: "call" },
  ];
  const saved = live.map(item => ({ ...item, turnId: "history" }));
  const reply = { kind: "message", turnId: "history", text: "Fixed" };
  assert.equal(finalReplyIndex(live, "t"), -1);
  assert.equal(savedFinalReply(live, saved, "t"), undefined);
  assert.equal(savedFinalReply(live, [...saved, reply, saved[0], reply], "t"), undefined);
  assert.equal(savedFinalReply(live, [...saved, reply], "t"), "Fixed");
  live.push({ ...reply, turnId: "t" });
  assert.equal(finalReplyIndex(live, "t"), 3);
  assert.equal(savedFinalReply(live, [...saved, reply], "t"), undefined);
  assert.equal(finalReplyIndex(live, "other"), -1);
});

test("text batches reuse history and live rows, then regroup on completion or skipped snapshots", () => {
  const history = Array.from({ length: 600 }, (_, turnId) =>
    ["user", "message", "result"].map(kind => ({ kind, id: kind + turnId, turnId, text: kind }))
  ).flat();
  const live = kind => ({ kind, turnId: "live", id: kind, text: kind });
  const initial = indexTranscript([...history, live("user"), live("thought"), live("message")]);
  const items = copyForTextBatch(initial.items);
  items[items.length - 1] = { ...items.at(-1), text: "updated" };
  const next = indexTranscript(items, initial);
  assert.equal(next.reused, initial.rows.length - 1);
  assert.equal(next.rows.at(-2), initial.rows.at(-2));
  assert.equal(initial.items.at(-1).text, "message");
  assert.deepEqual(next.rows, groupTranscript(items));

  const appended = copyForTextBatch(items);
  appended.push({ ...live("thought"), id: "more" });
  const extended = indexTranscript(appended, next);
  assert.equal(extended.reused, next.rows.length);
  assert.deepEqual(extended.rows, groupTranscript(appended));
  assert.deepEqual(indexTranscript(appended, initial).rows, extended.rows);
  const done = [...appended, live("result")];
  assert.deepEqual(indexTranscript(done, extended).rows, groupTranscript(done));
  const edited = items.slice();
  edited[1] = { ...edited[1], text: "changed" };
  const resumed = copyForTextBatch(edited);
  assert.deepEqual(indexTranscript(resumed, next).rows, groupTranscript(resumed));
});

test("indexed scrolling matches linear padding and search offsets at boundaries", () => {
  for (const length of [0, 1, 63, 64, 65, 2001]) {
    const heights = Array.from({ length }, (_, i) => 24 + i % 83 + 0.25);
    for (const gap of [0, 7.5]) {
      const layout = buildLayout(length, i => heights[i], gap);
      for (const i of [0, 1, 62, 64, 65, length - 1, length].filter(i => i >= 0 && i <= length)) {
        const y = rowOffset(layout, i);
        assert.equal(y, transcriptOffset(heights, i, gap) - (length && i === length ? gap : 0));
        for (const top of [y - 1, y, y + 1]) {
          for (const overscan of [0, 2, 6]) {
            assert.deepEqual(visibleRange(layout, top, 480, overscan), transcriptWindow(heights, top, 480, overscan, gap));
          }
        }
      }
    }
  }
});

test("a streamed tail and measured change reuse untouched blocks without mutating old offsets", () => {
  const old = buildLayout(10000, () => 50, 8);
  let reads = 0;
  const next = buildLayout(10001, i => {
    reads++;
    return i === 170 ? 100 : 50;
  }, 8, old, 9999, new Set([layoutBlock(170)]));
  assert.ok(reads <= 128);
  assert.equal(next.blocks[1], old.blocks[1]);
  assert.equal(rowOffset(next, 200), 11650);
  assert.equal(rowOffset(old, 200), 11600);
  assert.equal(rowOffset(next, 10001), 10001 * 58 + 50 - 8);
});

test("thoughts and tool calls fold into one collapsed activity group", () => {
  const tool = { kind: "tool", turnId: "t", title: "Read", status: "completed", id: "read", locations: [] };
  const rows = groupTranscript([
    { kind: "user", id: "u", turnId: "t", text: "Go" },
    { kind: "thought", id: "th1", turnId: "t", text: "plan" },
    tool,
    { ...tool, id: "edit", status: "failed" },
    { kind: "thought", id: "th2", turnId: "t", text: "next" },
    { ...tool, id: "write" },
    { kind: "message", id: "m", turnId: "t", text: "Done" },
  ]);
  assert.deepEqual(rows.map(row => row.kind), ["item", "activity", "item"]);
  assert.equal(rows[1].items.length, 5);
  assert.equal(activitySummary(rows[1].items), "2 thoughts · 3 tool calls");

  const asked = groupTranscript([
    { kind: "user", id: "u", turnId: "t", text: "Go" },
    tool,
    { ...tool, id: "q", title: "ask_question" },
    { ...tool, id: "after" },
  ]);
  assert.deepEqual(asked.map(row => row.kind === "activity" ? row.items.map(item => item.id) : row.item.id), ["u", ["read"], "q", ["after"]]);
});

test("streaming a thought after tools keeps the activity group together", () => {
  const tool = { kind: "tool", turnId: "live", title: "Read", status: "completed", id: "read", locations: [] };
  const initial = indexTranscript([
    { kind: "user", id: "u", turnId: "live", text: "Go" },
    tool,
    { ...tool, id: "edit" },
  ]);
  const appended = copyForTextBatch(initial.items);
  appended.push({ kind: "thought", id: "th", turnId: "live", text: "still" });
  const next = indexTranscript(appended, initial);
  assert.deepEqual(next.rows, groupTranscript(appended));
  assert.equal(next.rows.at(-1).kind, "activity");
  assert.equal(next.rows.at(-1).items.length, 3);

  const streamed = copyForTextBatch(next.items);
  streamed[streamed.length - 1] = { ...streamed.at(-1), text: "still thinking" };
  const updated = indexTranscript(streamed, next);
  assert.equal(updated.reused, next.rows.length - 1);
  assert.deepEqual(updated.rows, groupTranscript(streamed));
  assert.equal(updated.rows.at(-1).items.at(-1).text, "still thinking");
});

test("groupTranscript does not promote a pre-tool preamble into Run summary", () => {
  const withoutFinal = [
    { kind: "user", id: "u1", turnId: "t1", text: "Fix button", context: [], media: [], at: 0 },
    { kind: "message", id: "m1", turnId: "t1", text: "I'll inspect MobileHeader.tsx." },
    { kind: "tool", id: "c1", turnId: "t1", title: "Read", toolKind: "read", status: "completed", locations: [], content: [], rawInput: undefined, rawOutput: undefined },
    { kind: "result", id: "r1", turnId: "t1", result: { turnId: "t1", status: "done", code: 0, stopReason: "end_turn", recordId: null, message: null, stderr: "", argv: [] }, prompt: "Fix button", context: [], media: [], durationMs: 10 },
  ];
  const rowsNoFinal = groupTranscript(withoutFinal);
  assert.equal(rowsNoFinal[1]?.kind, "run");
  assert.equal(rowsNoFinal[1]?.hasSummary, false);
  assert.equal(rowsNoFinal[1]?.detailCount, 2);

  const withFinal = [
    ...withoutFinal.slice(0, 3),
    { kind: "message", id: "m2", turnId: "t1", text: "Updated both buttons." },
    withoutFinal[3],
  ];
  const rowsWithFinal = groupTranscript(withFinal);
  assert.equal(rowsWithFinal[1]?.kind, "run");
  assert.equal(rowsWithFinal[1]?.hasSummary, true);
  assert.equal(rowsWithFinal[1]?.summaryIndex, 3);
  assert.equal(rowsWithFinal[1]?.detailCount, 2);
});
