import assert from "node:assert/strict";
import test from "node:test";
import { rulePaths, transcriptPrompt, withAttachments } from "./transcript-prompt.ts";

test("rule matching uses typed file paths and attached files, excluding quoted context", () => {
  const text = 'Fix @src/App.tsx, (src/lib.rs:10:2) and "test docs/notes.md". See https://example.org/a.css';
  const paths = rulePaths(text, [
    { path: "src/App.tsx" }, { path: "src/main.ts", text: "example.py" },
    { path: "src/page.vue", page: {} }, { path: "other.cpp", chat: {} },
  ], [{ path: "img/icon.png" }]);
  assert.deepEqual(paths, ["src/App.tsx", "src/main.ts", "img/icon.png", "src/lib.rs", "test docs/notes.md"]);
  assert.deepEqual(rulePaths("What is this project?", [], []), []);
});

const catalog = "Skills from the user. Read SKILL.md first.\n\n### Review\n" + "details\n".repeat(2000);

test("history shows the request and compact context labels", () => {
  const body = withAttachments("Check the report", "long selection\n\nmore", [{ path: "notes/report.md" }]);
  const prompt = [
    "Follow these project rules from .ce-ade on every turn.\n\n--- rules ---\nRules",
    "<!-- ce-ade-tasks -->\nRun tests\n<!-- end of ce-ade-tasks -->",
    catalog + "\n<!-- end of skills -->",
    "<!-- ce-ade-mode -->\nWork\n<!-- /ce-ade-mode -->",
    body,
  ].join("\n\n");
  assert.deepEqual(transcriptPrompt(prompt), {
    text: "Check the report", labels: ["Tasks", "Skills", "notes/report.md"],
  });
});

test("Simple history combines native file and selection blocks without exposing contents", () => {
  const selection = withAttachments("Continue", "selected text", [{ path: "one.ts" }]);
  const prompt = withAttachments(selection, "file contents", [{ path: "two.ts" }]);
  assert.deepEqual(transcriptPrompt(prompt), { text: "Continue", labels: ["two.ts", "one.ts"] });
});

test("attachment-only turns retain a chip after provider whitespace trimming", () => {
  const prompt = withAttachments("", "private contents", [{ path: "report.md" }]);
  assert.deepEqual(transcriptPrompt(prompt.trim()), { text: "", labels: ["report.md"] });
});

test("clipped catalog without a request is identified instead of displayed", () => {
  assert.deepEqual(transcriptPrompt(catalog + "…"), { text: "", labels: ["Message preview incomplete"] });
});

test("ordinary requests, code and quoted skill markers remain intact", () => {
  for (const text of ["Skills from the user.", "Explain this:\n" + catalog, "src/app.ts\n```ts\ncode\n```"]) {
    assert.deepEqual(transcriptPrompt(text), { text, labels: [] });
  }
});
