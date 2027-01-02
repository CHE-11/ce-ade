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
import { livePlanUpdate, planDetails, planDirective, planRequest, planProgress, planReply, syncPlanFromAcpEntries } from "./agent-plan.ts";

const message = (text) => ({ kind: "message", turnId: "current", text });

const update = (body, end = "/plan-update", mode = "agent") =>
  planProgress([message(`Summary\n<!-- plan-update -->\n${body}\n<!-- ${end} -->`)], "current", mode);

test("carries the latest checklist across modes without duplicating it", () => {
  const markdown = "# Plan: Fix\n- [x] Edit\n- ~~Old step~~\n- [ ] Verify";
  const progress = update(markdown);
  assert.deepEqual(progress, { markdown, complete: false });
  for (const mode of ["simple", "ask", "agent", "debug", "swarm"]) {
    assert.equal(planDirective("rules", mode, progress.markdown).split(markdown).length, 2);
    assert.ok(planDirective("rules", mode).startsWith("rules"));
  }
});

test("any mode can start a saved checklist explicitly, never from ordinary replies or examples", () => {
  const markdown = "# Plan: Tasks\n- [ ] Check results";
  const block = `<!-- plan-update -->\n${markdown}\n<!-- /plan-update -->`;
  for (const mode of ["agent", "ask", "simple", "security-test", "custom"]) {
    const output = mode === "security-test" ? "<!-- ce-ade-security-report -->\n" + JSON.stringify({ stale: false, draft: { planAction: block } }) : block;
    assert.deepEqual(livePlanUpdate([message(output)], "current", mode), { markdown, source: "explicit" });
    assert.equal(livePlanUpdate([message(markdown)], "current", mode), null);
    const example = "Example:\n```md\n" + block + "\n```";
    assert.equal(livePlanUpdate([message(example)], "current", mode), null);
    assert.equal(planReply(example), example);
  }
  assert.match(planDirective("rules", "ask"), /<!-- plan-update -->/);
  assert.doesNotMatch(planDirective("rules", "ask"), /standalone/i);
  assert.match(planDirective("rules", "agent", undefined, false, true), /\.ce-ade\/plans\//);
  assert.match(planDirective("rules", "agent", markdown, false, true), /standalone Markdown/i);
});

test("requires explicit completion with no outstanding work", () => {
  assert.equal(update("Done", "plan-complete").complete, false);
  assert.equal(update("- [x] Done").complete, false);
  assert.equal(update("- [x] Done", "plan-complete").complete, true);
  assert.equal(update("- [x] Done", "plan-complete", "ask").complete, true);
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

test("unmarked proposals, other turns and internal notes never modify the plan", () => {
  assert.equal(planProgress([
    message("# Plan: Fix previews\n- [ ] Edit\n- [ ] Test"),
    message("<proposed_plan>\n# Fix previews\nDetails\n</proposed_plan>"),
    { ...message("<!-- plan-clear -->"), turnId: "old" },
    { ...message("<!-- plan-clear -->"), kind: "thought" },
  ], "current", "ask"), undefined);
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

test("/plan is a planning request; attach and clear only act on explicit unfenced lines", () => {
  assert.match(planRequest("/plan a new widget"), /Plan only.*\n\na new widget/);
  assert.equal(planRequest("/plans/notes.md"), "/plans/notes.md");
  const attach = "<!-- plan-attach: docs/Design notes.md -->";
  const clear = "<!-- plan-clear -->";
  assert.equal(planProgress([message(attach)], "current", "ask").attach, "docs/Design notes.md");
  assert.equal(planProgress([message(attach), message(clear)], "current", "simple").clear, true);
  assert.equal(planReply(`OK\r\n${attach}\r\n${clear}`), "OK");
  for (const text of [`~~~md\n${attach}\n${clear}\n~~~`, `Example: ${clear}`, '<!-- plan-update -->\n' + clear]) {
    assert.equal(planProgress([message(text)], "current", "agent"), undefined);
  }
  const report = (stale, errors = []) => message("<!-- ce-ade-security-report -->\n" + JSON.stringify({ stale, errors, draft: { planAction: clear } }));
  assert.equal(planProgress([message(clear)], "current", "security-test"), undefined);
  assert.equal(planProgress([report(false, ["Review failed"])], "current", "security-test"), undefined);
  assert.equal(planProgress([report(true)], "current", "security-test"), undefined);
  assert.equal(planProgress([report(false)], "current", "security-test").clear, true);
});

test("livePlanUpdate ignores unmarked prose and syncs ACP checklist completions", () => {
  assert.equal(livePlanUpdate([message("# Plan: Refactor\n## Goal\nClean up state\n- [ ] Step one")], "current", "ask"), null);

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

test("planDirective instructs continuous mid-run updates", () => {
  const md = "# Plan: Live\n- [ ] Step 1";
  const prompt = planDirective("Base", "agent", md, true);
  assert.match(prompt, /Continuously keep the plan up to date during the run/);
  assert.equal(prompt.split(md).length, 2);
});
