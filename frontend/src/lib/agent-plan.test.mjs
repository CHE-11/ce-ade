import assert from "node:assert/strict";
import test from "node:test";
import { planMarkdown } from "./agent-plan.ts";

const message = (text) => ({ kind: "message", turnId: "current", text });
const parse = (...texts) => planMarkdown(texts.map(message), "current");

test("keeps the complete plan across messages and skips progress", () => {
  assert.equal(parse("Reading files", "# Plan: Fix previews", "## Goal\nShow drafts"),
    "# Plan: Fix previews\n\n## Goal\nShow drafts");
});

test("unwraps Markdown and native plan responses", () => {
  const draft = "### Implementation Plan\n\n1. Update the parser";
  assert.equal(parse("```markdown\n" + draft + "\n```"), draft);
  assert.equal(parse("Here's the plan\n```md\n" + draft + "\n```"), draft);
  assert.equal(parse("Notes\n<proposed_plan>\n# Fix previews\nDetails\n</proposed_plan>"), "# Fix previews\nDetails");
});

test("recognizes custom titles, structured sections and plain checklists", () => {
  const draft = "# Fix previews\n## Goal\nShow drafts\n## Verification\nTest";
  assert.equal(parse(draft), draft);
  for (const text of ["1. Update parser\n2. Test previews", "- [ ] Edit\n- [ ] Test", "**Goal**\nFix\n**Risks**\nNone"]) {
    assert.equal(parse("Reading files", text), "# Plan: Implementation\n\n" + text);
  }
});

test("ignores questions, progress, other turns and internal notes", () => {
  assert.equal(parse("1. Which file?\n2. Which branch?"), undefined);
  assert.equal(parse("Which one?\n1. Red\n2. Blue"), undefined);
  assert.equal(parse("Reading files", "I need more context."), undefined);
  assert.equal(planMarkdown([
    { ...message("# Plan: Old"), turnId: "old" },
    { ...message("# Plan: Internal"), kind: "thought" },
  ], "current"), undefined);
});
