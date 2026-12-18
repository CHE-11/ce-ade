import assert from "node:assert/strict";
import test from "node:test";
import { parseChatFileEdits } from "./chat-file-edits.ts";

const files = [{ path: "notes.md", original: "old\n" }, { path: "second.txt", original: "second\n" }];
const reply = items => "Updated draft.\n\n```ce-ade-edits\n" + JSON.stringify(items) + "\n```";

test("Agent proposals keep the original snapshot for each explicitly referenced file", () => {
  const result = parseChatFileEdits(reply([
    { path: "second.txt", text: "" },
    { path: "notes.md", text: "new\n" },
  ]), files);
  assert.equal(result.reply, "Updated draft.");
  assert.deepEqual(result.edits, [
    { ...files[1], text: "" },
    { ...files[0], text: "new\n" },
  ]);
});

test("unreferenced paths and duplicate replacements cannot be applied", () => {
  for (const path of ["../notes.md", "other.txt", "NOTES.MD", "notes.md"]) {
    const text = reply([{ path: "notes.md", text: "new" }, { path, text: "bad" }]);
    assert.deepEqual(parseChatFileEdits(text, files), { reply: text, edits: [] });
  }
});

test("unchanged files do not produce review items", () => {
  assert.deepEqual(parseChatFileEdits(reply([{ path: "notes.md", text: "old\n" }]), files),
    { reply: "Updated draft.", edits: [] });
});
