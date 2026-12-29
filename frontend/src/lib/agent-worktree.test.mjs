import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("./agent-worktree.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture() {
  const calls = [], controller = new AbortController();
  let intent = { recordId: null };
  const job = {
    project: "/repo", agent: "codex", session: "a", simple: false, model: "test/model",
    prompt: "Fix chat focus", intent, signal: controller.signal,
    current: () => true, progress: value => { intent = value; },
  };
  const mocks = {
    ensureAgentSession: async () => { calls.push("ensure"); return { recordId: "id-a" }; },
    generateWorktreeNames: async (model, prompt, signal) => {
      calls.push("name");
      assert.equal(prompt, job.prompt);
      assert.equal(model, job.model);
      assert.equal(signal, controller.signal);
      return { branch: "fix-chat-focus", folder: "worktree-fix-chat-focus" };
    },
    createWorktree: async (project, repo, folder, branch, base) => {
      calls.push("create");
      assert.deepEqual([project, repo, folder, base], ["/repo", ".", "worktree-" + branch, "HEAD"]);
      return "/" + folder;
    },
    sameProject: (a, b) => a === b,
    checkRoot: async () => true,
    setSessionWorktree: async (...args) => {
      calls.push("bind");
      assert.deepEqual(args, ["/repo", "codex", "a", "id-a", "/worktree-fix-chat-focus"]);
    },
  };
  const api = {};
  new Function("require", "exports", js)(() => mocks, api);
  const run = async (options = {}) => {
    const result = await api.prepareWorktree({ ...job, ...options });
    calls.push("dispatch");
    return result;
  };
  return { api, calls, controller, job, mocks, run, latest: () => intent };
}

test("the composer captures one intent, protects duplicates and leaves other sends alone", async () => {
  const store = await readFile(new URL("./stores/agents.ts", import.meta.url), "utf8");
  const body = store.slice(store.indexOf("    selectAIWorktree: (key,"), store.indexOf("    cancel: async (target,"));
  const compiled = ts.transpileModule("const actions = {" + body + "};", {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const states = Object.fromEntries(["a", "b"].map(name => [name, { name, recordId: name, queue: [], workMode: "simple" }]));
  const active = { agent: "codex", name: "a" };
  const drafts = { a: { context: [{ path: "file" }], media: [] }, b: { context: [], media: [] } };
  const mocks = {
    get: () => ({ project: "/repo", states, active, clearRewind() {} }),
    ensureState: (_, name) => name, attachmentsFor: key => drafts[key], attachmentOf: x => x,
    patchSession: (key, change) => Object.assign(states[key], change(states[key])),
    patchAttachments: (key, patch) => Object.assign(drafts[key], patch),
    securityRepository: () => undefined,
    isSimpleMode: mode => mode === "simple", resolveQueue: (_, queue) => queue,
    profiling: false, queueOptions: () => ({}), preferences: () => ({}), newId: () => "turn", runNext() {},
  };
  const actions = new Function(...Object.keys(mocks), compiled + "\nreturn actions;")(...Object.values(mocks));
  actions.selectAIWorktree("a", { recordId: "a" });
  assert.equal(states.a.queue.length, 0);
  actions.send("other", { fromComposer: true, session: "b" });
  assert.equal(states.b.queue[0].worktree, undefined);
  actions.send("Fix focus", { fromComposer: true });
  actions.send("duplicate", { fromComposer: true });
  assert.equal(states.a.queue.length, 1);
  const first = states.a.queue.shift();
  assert.equal(first.text, "Fix focus");
  assert.equal(first.worktree.recordId, "a");
  assert.deepEqual(first.context, [{ path: "file" }]);
  states.a.running = { turnId: first.turnId };
  actions.send("duplicate", { fromComposer: true });
  actions.send("background", { isAutoFix: true });
  assert.equal(states.a.queue.length, 1);
  assert.equal(states.a.queue[0].worktree, undefined);
  states.a.running = null;
  states.a.worktreeIntent = { recordId: "a", failed: true, path: "/created" };
  actions.send("retry", { fromComposer: true });
  assert.equal(states.a.queue.shift().worktree.path, "/created");
  actions.selectAIWorktree("a");
  actions.send("follow-up", { fromComposer: true });
  assert.equal(states.a.queue.at(-1).worktree, undefined);
});

test("new and existing chats bind the exact record before returning", async () => {
  for (const recordId of [null, "id-a"]) {
    const { run, calls } = fixture();
    assert.deepEqual(await run({ intent: { recordId } }), { recordId: "id-a", path: "/worktree-fix-chat-focus" });
    assert.deepEqual(calls, [...recordId ? [] : ["ensure"], "name", "create", "bind", "dispatch"]);
  }
});

test("two chats claiming identical names use separate managed checkouts", async () => {
  const claimed = new Set(), bound = [];
  const jobs = [fixture(), fixture()];
  for (const { mocks } of jobs) {
    mocks.createWorktree = async (_, __, folder, branch) => {
      assert.equal(folder, "worktree-" + branch);
      if (claimed.has(branch)) throw "Choose an unused local branch name";
      claimed.add(branch);
      return "/" + folder;
    };
    mocks.setSessionWorktree = async (...args) => bound.push(args);
  }
  await Promise.all(jobs.map(({ run }, i) => run({ session: "s" + i, intent: { recordId: "r" + i } })));
  assert.deepEqual(bound.map(args => args.slice(2)), [
    ["s0", "r0", "/worktree-fix-chat-focus"], ["s1", "r1", "/worktree-fix-chat-focus-2"],
  ]);
  for (const job of jobs) assert.deepEqual(job.calls, ["name", "dispatch"]);
});

test("only known collisions retry and exhaustion is bounded", async () => {
  for (const [message, count] of [["Choose an unused host worktree folder name", 20], ["Permission denied", 1]]) {
    const { run, mocks, calls } = fixture();
    let attempts = 0;
    mocks.createWorktree = async () => { attempts++; throw Error(message); };
    await assert.rejects(run(), /names are taken|Permission denied/);
    assert.equal(attempts, count);
    assert.deepEqual(calls, ["ensure", "name"]);
  }
});

test("a failed bind preserves the created path and retry skips naming and Git", async () => {
  const { run, mocks, latest, calls } = fixture();
  const bind = mocks.setSessionWorktree;
  mocks.setSessionWorktree = async () => { throw Error("busy"); };
  await assert.rejects(run(), /busy/);
  mocks.setSessionWorktree = bind;
  await run({ intent: latest() });
  assert.deepEqual(calls, ["ensure", "name", "create", "bind", "dispatch"]);
});

test("stop during each asynchronous phase prevents dispatch", async () => {
  for (const phase of ["ensureAgentSession", "generateWorktreeNames", "createWorktree", "setSessionWorktree"]) {
    const { run, mocks, controller, calls, latest } = fixture();
    const original = mocks[phase];
    mocks[phase] = async (...args) => { const result = await original(...args); controller.abort(); return result; };
    await assert.rejects(run(), { name: "AbortError" });
    assert.ok(!calls.includes("dispatch"));
    if (phase === "createWorktree") assert.equal(latest().path, "/worktree-fix-chat-focus");
  }
});

test("invalid input and a replaced owner cannot proceed", async () => {
  const { run, mocks, calls } = fixture();
  await assert.rejects(run({ prompt: " " }), /Enter a prompt/);
  await assert.rejects(run({ model: "" }), /model/);
  assert.deepEqual(calls, []);
  let current = true;
  mocks.generateWorktreeNames = async () => { current = false; return { branch: "test-case", folder: "worktree-test-case" }; };
  await assert.rejects(run({ current: () => current }), /chat changed/);
  assert.deepEqual(calls, ["ensure"]);
});

test("an automatic worktree is named without a model or when the model fails", async () => {
  for (const names of [async () => null, async () => { throw Error("offline"); }]) {
    const { run, mocks, latest } = fixture();
    mocks.generateWorktreeNames = names;
    assert.equal((await run({ model: "", intent: { recordId: null, auto: true } })).path, "/worktree-fix-chat-focus");
    assert.equal(latest().auto, true);
  }
  const { api } = fixture();
  assert.equal(api.namesFromPrompt("Fix").branch, "chat-fix");
  assert.equal(api.namesFromPrompt("\u4fee\u6b63").branch, "chat-work");
  assert.ok(api.namesFromPrompt("internationalization ".repeat(9)).branch.length <= 60);
});

test("stopping while an automatic worktree is named does not fall back to other names", async () => {
  const { run, mocks, controller, calls } = fixture();
  mocks.generateWorktreeNames = async () => { controller.abort(); throw Error("aborted"); };
  await assert.rejects(run({ intent: { recordId: null, auto: true } }), { name: "AbortError" });
  assert.deepEqual(calls, ["ensure"]);
});

test("a new chat leaves the project only while another chat edits that folder", async () => {
  const { api, mocks } = fixture();
  const cwds = { own: undefined, main: "/repo", linked: "/worktree-a" };
  mocks.agentSessions = async () => Object.entries(cwds).map(([name, cwd]) => ({ name, cwd }));
  const chat = name => ({ agent: "codex", name });
  const needs = (own, ...editing) => api.needsWorktree("/repo", chat(own), editing.map(chat));
  assert.equal(await needs("own"), false);
  assert.equal(await needs("own", "main"), true);
  assert.equal(await needs("own", "unsaved"), true);
  assert.equal(await needs("own", "linked"), false);
  assert.equal(await needs("own", "linked", "main"), true);
  assert.equal(await needs("linked", "main"), false);
  mocks.checkRoot = async () => false;
  assert.equal(await needs("own", "main"), false);
});
