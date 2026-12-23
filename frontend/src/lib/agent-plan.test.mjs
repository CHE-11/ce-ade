import assert from "node:assert/strict";
import test from "node:test";
import { checklist, toggleStep } from "./agent-plan.ts";

test("toggle only the chosen marker, retaining numbered lists, fences and CRLF", () => {
  const source = "## A\r\n  1) [ ] **One**  \r\n~~~md\r\n- [ ] ignored\r\n~~~\r\n* [X] Two";
  const steps = checklist(source);
  assert.equal(steps.length, 2);
  assert.equal(planDetails(source).done, 1);
  assert.equal(toggleStep(source, steps[0].offset), source.replace("[ ]", "[x]"));
  assert.equal(toggleStep(source, steps[1].offset), source.replace("[X]", "[ ]"));
  assert.equal(toggleStep(source, 0), source);
  assert.equal(syncPlanFromAcpEntries(source,[{content:"ignored",status:"completed"}]),null);
});
import { livePlanUpdate, planDetails, planDirective, planMarkdown, planProgress, planReply, syncPlanFromAcpEntries } from "./agent-plan.ts";

const message = (text) => ({ kind: "message", turnId: "current", text });
const parse = (...texts) => planMarkdown(texts.map(message), "current");

const update = (body, end = "/plan-update", mode = "agent") =>
  planProgress([message(`Summary\n<!-- plan-update -->\n${body}\n<!-- ${end} -->`)], "current", mode);

test("carries the latest checklist across modes without duplicating it", () => {
  const markdown = "# Plan: Fix\n- [x] Edit\n- ~~Old step~~\n- [ ] Verify";
  const progress = update(markdown);
  assert.deepEqual(progress, { markdown, complete: false });
  for (const mode of ["plan", "ask", "agent", "debug", "swarm"]) {
    assert.equal(planDirective("rules", mode, progress.markdown).split(markdown).length, 2);
    assert.equal(planDirective("rules", mode), "rules");
  }
});

test("requires explicit completion with no outstanding work", () => {
  assert.equal(update("Done", "plan-complete").complete, false);
  assert.equal(update("- [x] Done").complete, false);
  assert.equal(update("- [x] Done", "plan-complete").complete, true);
  assert.equal(update("- [x] Done", "plan-complete", "ask").complete, false);
  assert.equal(update("- [x] Done\n  1. [ ] Verify", "plan-complete").complete, false);
  assert.equal(update(" ", "plan-complete"), undefined);
  for (const text of ["Done", "<!-- plan-update -->\nPartial", "<!-- plan-complete -->"]) {
    assert.equal(planProgress([message(text)], "current", "agent"), undefined);
  }
});

test("tracks named plans and resumes from the first open step", () => {
  const md = "# Plan: Task groups\n- [X] Read\n- ~~Dropped~~\n  2. [ ] Wire events\n- [ ] Verify";
  assert.deepEqual(planDetails(md), { name: "Task groups", total: 3, done: 1, next: "Wire events" });
  const build = planDirective("", "agent", md, true);
  assert.match(build, /Implement the remaining checklist/);
  assert.equal(build.split(md).length, 2);
  assert.doesNotMatch(planDirective("", "ask", md), /Implement the remaining checklist/);
});

test("keeps the visible summary and preserves interrupted updates for recovery", () => {
  const draft = "Added tests.\n<!-- plan-update -->\n# Plan: Tests\n- [x] Done";
  assert.equal(planReply(draft, true), "Added tests.");
  assert.equal(planReply(draft), draft);
  assert.equal(planReply(draft + "\n<!-- plan-complete -->"), "Added tests.");
  assert.equal(planReply(draft + "\n<!-- /plan-update -->"), "Added tests.");
});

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

test("strips mid-turn plan-update blocks cleanly and picks the latest update across messages", () => {
  const firstUpdate = "# Plan: Auth\n- [x] Inspect\n- [ ] Edit";
  const secondUpdate = "# Plan: Auth\n- [x] Inspect\n- [x] Edit\n- [ ] Test";
  const items = [
    message(`Checked files.\n<!-- plan-update -->\n${firstUpdate}\n<!-- /plan-update -->\n\nApplying edits now.`),
    message(`Edits applied.\n<!-- plan-update -->\n${secondUpdate}\n<!-- /plan-update -->`),
  ];
  assert.equal(planReply(items[0].text, false), "Checked files.\n\nApplying edits now.");
  assert.equal(planReply(items[1].text, true), "Edits applied.");
  assert.deepEqual(planProgress(items, "current", "agent"), { markdown: secondUpdate, complete: false });
});

test("livePlanUpdate streams Plan Mode drafts and syncs ACP checklist completions", () => {
  const streamed = livePlanUpdate(
    [message("# Plan: Refactor\n## Goal\nClean up state\n- [ ] Step one")],
    "current",
    "plan",
  );
  assert.deepEqual(streamed, {
    markdown: "# Plan: Refactor\n## Goal\nClean up state\n- [ ] Step one",
    source: "stream",
  });

  const basePlan = "# Plan: Build\n- [ ] Update backend router\n- [ ] Update frontend panel\n- [ ] Run test suite";
  const synced = syncPlanFromAcpEntries(basePlan, [
    { content: "Update backend router", status: "completed" },
    { content: "Update frontend panel", status: "in_progress" },
    { content: "Run test suite", status: "pending" },
  ]);
  assert.equal(synced, "# Plan: Build\n- [x] Update backend router\n- [ ] Update frontend panel\n- [ ] Run test suite");

  const acpLive = livePlanUpdate(
    [{ kind: "plan", turnId: "current", entries: [{ content: "Update backend router", status: "completed" }] }],
    "current",
    "agent",
    basePlan,
  );
  assert.deepEqual(acpLive, {
    markdown: "# Plan: Build\n- [x] Update backend router\n- [ ] Update frontend panel\n- [ ] Run test suite",
    source: "acp",
  });
});

test("planDirective instructs continuous mid-run updates outside plan mode", () => {
  const md = "# Plan: Live\n- [ ] Step 1";
  const prompt = planDirective("Base", "agent", md, true);
  assert.match(prompt, /Continuously keep the plan up to date during the run/);
  assert.equal(prompt.split(md).length, 2);
});
