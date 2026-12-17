import assert from "node:assert/strict";
import test from "node:test";
import { proposedText } from "./standalone-context.ts";

test("file review rejects stale drafts and ambiguous replacements", () => {
  const block = "```txt\nnew\n```";
  assert.equal(proposedText(block, "old", "old"), "new");
  assert.equal(proposedText(block, "old", "changed"), null);
  assert.equal(proposedText(block + "\n" + block, "old", "old"), null);
});
import { editedPaths, mergeToolEdits, reviewPath, toolLocations } from "./agent-edits.ts";
import { normalizePath } from "./tree.ts";
import { resolveFileReview, sameFileText } from "./agent-file-review.ts";

const tool = { toolKind: "edit", content: [], locations: [] };

test("file review prefers complete agent edits and preserves empty or deleted files", async () => {
  const unexpected = () => assert.fail("unexpected read");
  const created = await resolveFileReview(null, "", unexpected, unexpected);
  assert.deepEqual(created, { oldText: null, newText: "", source: "agent" });
  const deleted = await resolveFileReview("", undefined, async () => null, unexpected);
  assert.deepEqual(deleted, { oldText: "", newText: null, source: "disk" });
  assert.equal(sameFileText(null, ""), false);
  assert.equal(sameFileText("a\r\n", "a\n"), true);
  assert.equal(sameFileText("a\n", "a\nb\n"), false);
});

test("path-only changes compare Git HEAD with the actual working file", async () => {
  const head = async () => ({ text: "original", missing: false, truncated: false, binary: false });
  const review = await resolveFileReview(undefined, undefined, async () => "edited", head);
  assert.deepEqual(review, { oldText: "original", newText: "edited", source: "head" });
  const deleted = await resolveFileReview(undefined, undefined, async () => null, head);
  assert.deepEqual(deleted, { oldText: "original", newText: null, source: "head" });
  const added = await resolveFileReview(undefined, "partial", async () => "disk", async () => ({ missing: true }));
  assert.deepEqual(added, { oldText: null, newText: "disk", source: "untracked" });
});

test("unsafe comparisons never produce a restorable before-image", async () => {
  for (const head of [{ binary: true }, { truncated: true }, { text: "\uFFFD" }]) {
    await assert.rejects(resolveFileReview(undefined, undefined, async () => "disk", async () => head));
  }
  await assert.rejects(resolveFileReview(undefined, undefined, async () => null, async () => ({ missing: true })));
});

test("completion retains earlier diffs and locations across a multi-file edit", () => {
  const first = { ...tool, content: [{ type: "diff", path: "a" }], locations: [{ path: "b" }] };
  const last = { ...tool, content: [{ type: "diff", path: "c" }], locations: [] };
  mergeToolEdits(first, last);
  assert.deepEqual(editedPaths(last).sort(), ["a", "b", "c"]);
});

test("a partial completion preserves the original before text for Cancel", () => {
  const first = { ...tool, content: [{ type: "diff", path: "a", oldText: "", newText: "draft" }] };
  const last = { ...tool, content: [{ type: "diff", path: "a", newText: "final" }] };
  mergeToolEdits(first, last);
  assert.deepEqual(last.content, [{ type: "diff", path: "a", oldText: "", newText: "final" }]);
});

test("collects every patch target including both sides of a move", () => {
  const patch = ["*** Begin Patch", "*** Update File: a", "*** Move to: b", "*** Delete File: c",
    "*** Add File: d", "*** End Patch"].join("\r\n");
  assert.deepEqual(editedPaths({ ...tool, toolKind: "other", rawInput: { patch } }), ["a", "b", "c", "d"]);
});

test("uses write inputs without treating reads as edits", () => {
  const rawInput = { file_path: "a" };
  assert.deepEqual(editedPaths({ ...tool, rawInput }), ["a"]);
  assert.deepEqual(editedPaths({ ...tool, toolKind: "read", rawInput }), []);
});

test("normalizes project paths and rejects outside paths", () => {
  assert.equal(reviewPath("./src\\file"), "src/file");
  for (const path of ["../file", "src/../../file", "/file", "C:\\file", "\\\\server\\file"]) {
    assert.equal(reviewPath(path), null);
  }
});

test("wrapped patch edits stay with their tool even when completion replaces its input", () => {
  const patch = "*** Begin Patch\n*** Update File: src/AgentChat.tsx\n@@\n-old\n+new\n*** End Patch";
  for (const argument of [JSON.stringify(patch), "`" + patch + "`"]) {
    const code = "text(await tools.apply_patch(" + argument + "))";
    const start = { ...tool, toolKind: "other", rawInput: { code } };
    const end = { ...tool, toolKind: "other", rawInput: {}, status: "completed" };
    mergeToolEdits(start, end);
    assert.deepEqual(editedPaths(end), ["src/AgentChat.tsx"]);
    assert.deepEqual(editedPaths({ ...start, toolKind: "read" }), []);
    assert.deepEqual(editedPaths({ ...start, rawInput: { code: "print(" + argument + ")" } }), []);
  }
});

test("structured change maps include both sides of moves and skip unknown entries", () => {
  const changes = { a: { type: "update", move_path: "b" }, c: { type: "delete" }, d: { type: "add" }, e: {} };
  assert.deepEqual(editedPaths({ ...tool, rawInput: { changes } }), ["a", "b", "c", "d"]);
});

test("successful dynamic patch output supplies paths without treating shell output as edits", () => {
  const rawOutput = "Success. Updated the following files:\nM src/a file.ts\nA b\nD c";
  assert.deepEqual(editedPaths({ ...tool, title: "apply_patch", rawOutput }), ["src/a file.ts", "b", "c"]);
  assert.deepEqual(editedPaths({ ...tool, title: "Read log", rawOutput }), []);
});

test("malformed tool locations without string paths do not crash path normalization or edit tracking", () => {
  assert.deepEqual(toolLocations([null, {}, { line: 4 }, { path: undefined }, { filePath: "a.ts" }, { path: "b.ts", line: 9 }]), [
    { path: "a.ts" },
    { path: "b.ts", line: 9 },
  ]);
  assert.equal(normalizePath(undefined), "");

  const editWithBadLoc = { ...tool, toolKind: "edit", locations: [null, {}, { path: undefined }] };
  assert.deepEqual(editedPaths(editWithBadLoc), []);

  const prev = { ...tool, toolKind: "edit", locations: [{ path: "keep.ts" }, { path: undefined }] };
  const next = { ...tool, toolKind: "edit", locations: [{ path: undefined }, { file_path: "added.ts" }] };
  mergeToolEdits(prev, next);
  assert.deepEqual(next.locations, [{ path: "keep.ts" }, { path: "added.ts" }]);
  assert.deepEqual(editedPaths(next), ["keep.ts", "added.ts"]);
});
