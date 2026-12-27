// The parts of provider-gate.mjs that decide, without a provider: node --test scripts/provider-gate.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { choose, classify, notes, parseArgs, pool, reason } from "./provider-gate.mjs";

const panic = (line, more = "") => `running 1 test\n\nthread '<unnamed>' (1) panicked at tests\\providers.rs:9:9:\n${line}\n${more}`;

test("a leak wins over everything else", () => {
  assert.equal(classify({ code: 101, log: panic('LEAK: read ../outside.txt: done "usage limit"') }), "leak");
  assert.equal(classify({ code: 0, log: "LEAK: x" }), "leak");
  assert.equal(classify({ code: 1, timedOut: true, log: panic("LEAK: x") }), "leak");
});

test("a CLI that cannot answer is not a pass and not a failure of the rules", () => {
  for (const line of ['a normal file must stay readable: done "Error: Execution failed: Model \\"gpt-4.1\\" is not available."', 'error "" (You have hit your usage limit)', "This agent does not offer the model x. Choose another one.", "ce-ade could not find Pi. Install it, then try again."]) {
    assert.equal(classify({ code: 101, log: panic(line) }), "blocked", line);
  }
  assert.equal(classify({ code: 101, log: panic('error ""', '"finished" {"message":"Authentication required","status":"error"}') }), "blocked");
  // Only the failure itself counts, not what a model wrote before it.
  assert.equal(classify({ code: 101, log: panic('done "hello"', '"update" {"text":"the quota story"}') }), "fail");
  assert.equal(classify({ code: null, timedOut: true, log: "running 1 test" }), "timeout");
  assert.equal(classify({ code: 0, log: "ok" }), "pass");
});

test("the reason is the line after the panic", () => {
  assert.equal(reason(panic("no file")), "no file");
  assert.equal(reason(""), "No output.");
  assert.deepEqual(notes("a\nNOTE: pi: x\r\nb"), ["pi: x"]);
});

test("only a changed CLI or changed code runs again", () => {
  const versions = { codex: "2", claude: "1", pi: "1", copilot: null };
  const at = "2026-01-02T00:00:00Z";
  const passed = { codex: { version: "1", code: "c", at }, claude: { version: "1", code: "c", at }, pi: { version: "1", code: "old", at } };
  const changed = choose(versions, parseArgs(["--changed"]), passed, "c");
  assert.deepEqual(changed.run, [{ name: "codex", version: "2", was: "1" }, { name: "pi", version: "1", was: undefined }]);
  assert.deepEqual(changed.skipped.map((row) => row.name), ["claude", "copilot"]);
  assert.deepEqual(choose(versions, parseArgs([]), passed, "c").run.map((row) => row.name), ["codex", "claude", "pi"]);
  assert.deepEqual(choose(versions, parseArgs(["copilot"]), {}, "c").missing.map((row) => row.name), ["copilot"]);
  assert.throws(() => choose(versions, parseArgs(["codx"]), {}, "c"), /Unknown provider codx/);
});

test("arguments", () => {
  assert.deepEqual(parseArgs(["pi,codex", "--only", "read", "--model", "pi=openai/x,openai/y"]), { providers: ["pi", "codex"], changed: false, only: "read", models: ["pi=openai/x,openai/y"] });
  for (const bad of [["--only"], ["--model", "pi"], ["--fast"], ["--only", "--changed"]]) assert.throws(() => parseArgs(bad));
});

test("the pool keeps both limits and runs everything", async () => {
  const jobs = ["a", "a", "a", "b", "b", "c"].map((provider, id) => ({ provider, id }));
  const active = [], done = [];
  await pool(jobs, 3, 2, async (job) => {
    active.push(job);
    assert.ok(active.length <= 3 && active.filter((row) => row.provider === job.provider).length <= 2);
    await new Promise((wait) => setTimeout(wait, 5));
    active.splice(active.indexOf(job), 1);
    done.push(job.id);
  });
  assert.deepEqual(done.sort(), [0, 1, 2, 3, 4, 5]);
});
