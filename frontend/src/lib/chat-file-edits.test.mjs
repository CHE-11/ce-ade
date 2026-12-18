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

test("only the native grant for an exact attachment survives model output", () => {
  const file = { path: "files/nested/a.txt", original: "draft", grant: "native" };
  const result = parseChatFileEdits(reply([{ path: file.path, text: "edited", grant: "forged" }]), [file]);
  assert.deepEqual(result.edits, [{ ...file, text: "edited" }]);
  for (const path of ["files/b.txt", "files/nested/../a.txt", "files/NESTED/a.txt", "a.txt"]) {
    assert.equal(parseChatFileEdits(reply([{ path, text: "changed" }]), [file]).edits.length, 0);
  }
  assert.equal(parseChatFileEdits(reply([{ path: file.path, text: "edited" }]), []).edits.length, 0);
});

test("an explicitly named Python replacement is reviewable, even with an explanation after it", () => {
  const file = { path: "files/test.py", original: "", grant: "g" };
  const text = 'print("Hello, World!")\n';
  const code = "\n\n```python\n" + text + "```\nRunning the script will print Hello, World!";
  for (const intro of ["Proposed replacement for files/test.py:", "Replace the contents of `files/test.py` with:"]) {
    assert.deepEqual(parseChatFileEdits(intro + code, [file]).edits, [{ ...file, text }]);
  }
  for (const intro of ["Example:", "Proposed replacement for other.py:", "Proposed replacement for files/TEST.py:"]) {
    assert.deepEqual(parseChatFileEdits(intro + code, [file]).edits, []);
  }
  assert.deepEqual(parseChatFileEdits("Proposed replacement for files/test.py:" + code + code, [file]).edits, []);
});

test("unchanged files do not produce review items", () => {
  assert.deepEqual(parseChatFileEdits(reply([{ path: "notes.md", text: "old\n" }]), files),
    { reply: "Updated draft.", edits: [] });
});

test("a single empty Python file can be edited with text alone, but explicit targets must match", () => {
  const file = { path: "files/test.py", original: "", grant: "test-grant" };
  const text = 'print("Hello, World!")\n';
  const result = parseChatFileEdits("", [file], [{ text }]);
  assert.deepEqual(result.edits, [{ ...file, text }]);
  assert.match(result.reply, /review/);
  for (const bad of [{ path: "test.py", text }, { path: "../test.py", text }, { text: 1 }, { text: "\0" }]) {
    assert.throws(() => parseChatFileEdits("", [file], [bad]));
  }
  assert.throws(() => parseChatFileEdits("", [], [{ text }]));
  assert.throws(() => parseChatFileEdits("", files, [{ text }]));
  assert.throws(() => parseChatFileEdits("", files, [{ path: "notes.md", text }, { path: "other", text }]));
  assert.deepEqual(parseChatFileEdits("Example:\n```python\nprint(1)\n```", [file]).edits, []);
});
