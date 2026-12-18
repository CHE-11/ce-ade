import assert from "node:assert/strict";
import { test } from "node:test";
import { cursorEdit, completionDelay, completionHints, completionContext, completionEdit, completionQueue, completionSkipReason, focusedContext, strayWordsDeletion } from "./inline-completion.ts";

test("context reads bounded ranges around the live cursor", () => {
  const source = "x".repeat(7000) + "y".repeat(3000);
  const read = (offset) => completionContext((a, b) => source.slice(a, b), offset, source.length);
  assert.equal(read(0).before, "");
  assert.deepEqual(read(7000), { before: "x".repeat(2600), after: "y".repeat(900) });
  assert.equal(read(source.length).after, "");
});

function insert(text, before = "", after = "", multi = true, eol = "\n") {
  return completionEdit(JSON.stringify({ insert: text }), { before, after }, multi, eol);
}

test("keeps indentation, line endings and multiline function bodies", () => {
  assert.equal(insert("\n\treturn 1;\n}", "function f() {", "\n}", true, "\r\n"), "\r\n\treturn 1;");
  assert.equal(insert("  foo\r\n  bar"), "  foo\n  bar");
  assert.equal(insert("val\n  bar", "", "", false), "val");
  assert.equal(insert("\n  foo", "", "", false), "");
});

test("removes echoed identifiers, quotes, closing delimiters and following lines", () => {
  assert.equal(insert("console.log()", "con"), "sole.log()");
  assert.equal(insert("sole.log()", "con"), "sole.log()");
  assert.equal(insert('hello")', 'fn("', '")'), "hello");
  assert.equal(insert("x);", "call(", ");"), "x");
  assert.equal(insert("foo\nreturn x;", "", "\nreturn x;\n}"), "foo");
  assert.equal(insert("foo", "", "foo"), "");
});

test("rejects prose and invalid output, unwraps fenced JSON and code", () => {
  const code = { before: "", after: "" };
  for (const raw of ["", "Here is your code", "{}", "null", '{"insert":1}', '{"insert":"x']) {
    assert.equal(completionEdit(raw, code, true, "\n"), "");
  }
  const fence = "\x60\x60\x60";
  assert.equal(completionEdit(fence + 'json\n{"insert":"ok"}\n' + fence, code, true, "\n"), "ok");
  assert.equal(insert(fence + "ts\n  return 1;\n" + fence), "  return 1;");
});

test("deletes stray prose and replaces a typo spanning the cursor only on an exact match", () => {
  const context = { before: "request.user;\r\n\r\n  Even better ", after: "\r\n\r\n  const startTime" };
  const deletion = { removeBefore: "  Even better ", removeAfter: "", insert: "" };
  assert.deepEqual(completionEdit(JSON.stringify(deletion), context, true, "\r\n"),
    { startDelta: -deletion.removeBefore.length, removed: deletion.removeBefore, insert: "" });
  for (const invalid of [{ removeBefore: "Even better" }, { removeBefore: null }, { removeAfter: "\r\n" },
    { insert: undefined }, { insert: deletion.removeBefore }, { insert: "x\ny" }]) {
    assert.equal(completionEdit(JSON.stringify({ ...deletion, ...invalid }), context, false, "\r\n"), "");
  }
  const replacement = { removeBefore: "cons", removeAfter: "loe", insert: "console" };
  assert.deepEqual(completionEdit(JSON.stringify(replacement), { before: "  cons", after: "loe.log()" }, false, "\n"),
    { startDelta: -4, removed: "consloe", insert: "console" });
});

test("heading completions omit later sections and discard repeated or truncated text", () => {
  const section = "## Getting started\n\n1. Sign in to your account.";
  const context = { before: "# Reviewing and ", after: "\nIntroduction\n\n" + section };
  assert.deepEqual(focusedContext(context), { before: context.before, after: "" });
  assert.equal(completionEdit('{"insert":"\\n\\n## Getting', context, true, "\n"), "");
  assert.equal(insert("\n\n" + section, context.before, context.after), "");
  assert.equal(insert("testing\n\n" + section, context.before, context.after), "testing");
});

test("manual context shifts at file edges and stays bounded", () => {
  const file = "start" + "x".repeat(40000) + "end";
  for (const offset of [0, 20000, file.length]) {
    const { before, after } = completionContext((a, b) => file.slice(a, b), offset, file.length, true);
    assert.equal(before.length + after.length, 32000);
    assert.equal(before + after, file.slice(offset - before.length, offset + after.length));
  }
});

test("a unique edit can target either side of the cursor and span CRLF lines", () => {
  const context = { before: "old\r\nvalue\r\nx", after: "\r\nx\r\nlater" };
  const edit = (find, insert, multi = true) => completionEdit(JSON.stringify({ find, insert }), context, multi, "\r\n");
  assert.deepEqual(edit("old\nvalue", "new\nvalue"), {
    startDelta: -context.before.length, removed: "old\r\nvalue", insert: "new\r\nvalue",
  });
  assert.deepEqual(edit("later", ""), { startDelta: 5, removed: "later", insert: "" });
  assert.equal(edit("x", "duplicate"), "");
  assert.equal(edit("missing", "stale"), "");
  assert.equal(edit("old\nvalue", "one", false), "");
  assert.equal(edit("later", "later"), "");
  assert.equal(edit("", "unanchored"), "");
});

test("manual improvements bypass a cached automatic continuation", async () => {
  const queue = completionQueue();
  const context = { before: "start", after: "end" };
  await queue.request("auto", context, 0, async () => "cached");
  assert.equal(await queue.request("manual", context, 0, async () => "fresh", undefined, true), "fresh");
});

test("local deletion needs both stray words and an unexpected identifier diagnostic", () => {
  const line = "  Even better ";
  assert.deepEqual(strayWordsDeletion(line, line.length + 1, ["1434"]), { startDelta: -line.length, removed: line, insert: "" });
  assert.equal(strayWordsDeletion(line, 5, ["2304"]), undefined);
  for (const source of ["// Even better", "  user", "  call();", "  'Even better'"]) {
    assert.equal(strayWordsDeletion(source, 3, ["1434"]), undefined);
  }
});

test("empty replies and deletions never suppress the next request or become cached insertions", async () => {
  const queue = completionQueue();
  const code = { before: "  Even better ", after: "\n" };
  const ask = result => queue.request("key", code, 0, async () => result);
  const deletion = { startDelta: -code.before.length, removed: code.before, insert: "" };
  assert.equal(await ask(""), "");
  assert.deepEqual(await ask(deletion), deletion);
  assert.equal(await ask("fresh"), "fresh");
});

test("all file types when enabled reach the explicit ignore check", () => {
  const reason = path => completionSkipReason("c:/app", path, true);
  for (const file of ["src/index.ts", "readme.md", "config.yaml", "ci.yml", "data.json", "file.unknown",
    "Makefile", ".env", "dist/a.min.js", "generated/model.generated.cs", "secrets.py", "key.pem"]) {
    assert.equal(reason("c:/app/" + file), undefined, file);
  }
  assert.match(completionSkipReason("c:/other", "c:/other/main.rs", false), /disabled in Settings/);
  assert.equal(completionSkipReason("c:/other", "c:/other/main.rs", true), undefined);
  assert.equal(reason("c:/app2/a.ts"), "Skipped file outside the active project");
  assert.equal(reason("c:/app/../a.ts"), "Skipped file outside the active project");
});

test("rapid edits debounce to one gateway call, deduplicate and reuse predictions", async () => {
  const queue = completionQueue();
  let calls = 0;
  const ask = before => queue.request(before, { before, after: "" }, 10, async () => { calls++; return "sole"; });
  const first = ask("co");
  const second = ask("con");
  assert.equal(second, ask("con"));
  assert.equal(await first, "");
  assert.equal(await second, "sole");
  assert.equal(await ask("cons"), "ole");
  assert.equal(calls, 1);
});

test("abort in-flight work and discard late replies even if the gateway ignores cancellation", async () => {
  const queue = completionQueue();
  const code = { before: "x", after: "" };
  const started = Promise.withResolvers();
  const late = Promise.withResolvers();
  const stale = queue.request("1", code, 0, signal => { started.resolve(signal); return late.promise; });
  const signal = await started.promise;
  queue.cancel();
  assert.equal(signal.aborted, true);
  late.resolve("stale");
  assert.equal(await stale, "");
  assert.equal(await queue.request("2", code, 0, async () => "fresh"), "fresh");
});

test("saved exclusions block automatic, manual and cached completions without contacting the gateway", async () => {
  let allowed = false;
  const queue = completionQueue(async () => allowed);
  let calls = 0;
  const ask = delay => queue.request("version", { before: "con", after: "" }, delay, async () => {
    calls++;
    return "sole";
  });
  assert.equal(await ask(10), "");
  assert.equal(await ask(0), "");
  assert.equal(calls, 0);
  allowed = true;
  assert.equal(await ask(0), "sole");
  allowed = false;
  assert.equal(await ask(0), "");
  assert.equal(calls, 1);
});

test("cancelling during a pending file rule check prevents generation", async () => {
  const started = Promise.withResolvers();
  const decision = Promise.withResolvers();
  const queue = completionQueue(() => { started.resolve(); return decision.promise; });
  let calls = 0;
  const pending = queue.request("file", { before: "x", after: "" }, 0, async () => { calls++; return "y"; });
  await started.promise;
  queue.cancel();
  decision.resolve(true);
  assert.equal(await pending, "");
  assert.equal(calls, 0);
});

test("gateway failures back off without propagating errors", async () => {
  const queue = completionQueue();
  const code = { before: "x", after: "" };
  assert.equal(await queue.request("1", code, 0, async () => { throw { statusCode: 429 }; }), "");
  assert.equal(await queue.request("2", code, 0, async () => "unexpected"), "");
});

test("automatic insertions exclude broader edits and malformed or repeated output", () => {
  const code = {before: "user.na", after: ");"};
  const ask = raw => cursorEdit(raw, code, true, "\n");
  assert.equal(ask('{"insert":"name);"}').text, "me");
  for (const raw of ['{"find":"user","insert":"item"}','{"removeBefore":"na","insert":""}', '{"insert":"', '{"insert":");"}', '{"insert":"Here is the answer"}']) {
    assert.ok(ask(raw).reason);
  }
  assert.equal(completionDelay(350, "user.", false), 105);
  assert.equal(completionDelay(350, "user", false), 210);
  assert.equal(completionDelay(350, "user.", true), 350);
});

test("bounded current file hints prioritize symbols used at the cursor", () => {
  const code = {before:"return profile.", after:""};
  const head = "import { profile } from './data';\n" + "const other = 3;\n".repeat(5000);
  const hints = completionHints((a,b) => head.slice(a,b), head.length + code.before.length, code);
  assert.ok(hints.startsWith("import { profile }"));
  assert.ok(hints.length <= 1500);
});

test("rolling prefixes, backspace, scope and policy invalidation", async () => {
  const q = completionQueue();
  let calls = 0;
  const ask = (before, offset, scope="a") => q.request(before, {before, after:""}, 0,
    async () => { calls++; return "sole"; }, undefined, false, offset, scope);
  assert.equal(await ask("xcon", 10), "sole");
  assert.equal(await ask("cons", 11), "ole");
  assert.equal(await ask("xcon", 10), "sole");
  assert.equal(calls, 1);
  await ask("xcon", 10, "b");
  q.clear();
  await ask("xcon", 10);
  assert.equal(calls, 3);
});
