import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "../desktop/frontend/node_modules/typescript/lib/typescript.js";

test("opening Settings keeps the workbench, Monaco and unvisited panels off the startup path", async () => {
  const root = new URL("../desktop/frontend/src/", import.meta.url);
  const visited = new Set();
  async function visit(url) {
    if (visited.has(url.href) || !url.href.startsWith(root.href)) return;
    visited.add(url.href);
    const source = await readFile(url, "utf8");
    const file = ts.createSourceFile(url.pathname, source, ts.ScriptTarget.Latest);
    for (const node of file.statements) {
      if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
      if (!node.moduleSpecifier || node.isTypeOnly || node.importClause?.isTypeOnly) continue;
      const spec = node.moduleSpecifier.text;
      assert.doesNotMatch(spec, /^(monaco-editor)(\/|$)|\/(Workbench\.page|DocsWindow|ShortcutsPanel)$/, url.pathname + " imports " + spec);
      if (!spec.startsWith(".") && !spec.startsWith("@/")) continue;
      const target = spec.startsWith("@/") ? new URL(spec.slice(2), root) : new URL(spec, url);
      if (!target.href.startsWith(root.href)) continue;
      for (const suffix of [".ts", ".tsx", "/index.ts", "/index.tsx"]) {
        const child = new URL(target.href + suffix);
        if (existsSync(child)) {
          await visit(child);
          break;
        }
      }
    }
  }
  await visit(new URL("main.tsx", root));
  await visit(new URL("components/Settings/SettingsWindow.tsx", root));
});

async function load(name, globals = {}, dependencies = {}) {
  const source = await readFile(new URL(`../desktop/frontend/src/lib/${name}.ts`, import.meta.url), "utf8");
  if (name === "agent-transcript-rows") {
    dependencies["./agent-questions-match.mjs"] = await import("../desktop/frontend/src/lib/agent-questions-match.mjs");
    dependencies["./code-mode"] = await load("code-mode");
  }
  const exports = {};
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  vm.runInNewContext(compiled.outputText, {
    exports,
    require: (id) => {
      assert.ok(id in dependencies, `Unexpected dependency ${id}`);
      return dependencies[id];
    },
    ...globals,
  });
  return exports;
}

test("remote text wakes only its transcript, batches storage and releases subscriptions", async () => {
  const deps={"./stream":await load("remote/stream"),"./capabilities":await load("remote/capabilities")};
  deps["./protocol"]=await load("remote/protocol",{},deps);
  let timer, scheduled=0, updates=0, other=0, global=0, writes=0;
  const {Exchange}=await load("remote/exchange",{
    setTimeout(fn){timer=fn;return ++scheduled;},clearTimeout(){}
  },deps);
  const device={id:crypto.randomUUID(),owner:"agent",key:"key",revision:1,rules:{...deps["./protocol"].denied,receiveResponse:"allow"}};
  const db={getItem:k=>k==="test"?JSON.stringify({devices:[device]}):null,setItem(){writes++;}};
  const exchange=new Exchange({},db,()=>{global++;},()=>{});
  exchange.load("test");
  const link={};
  exchange.links.set(device.id,link);
  const job={id:crypto.randomUUID(),peer:device.id,revision:1,prompt:"test",config:{},accepted:true,
    state:"running",responses:true,seq:0,text:"",stages:["Read file"]};
  const unrelated={...job,id:crypto.randomUUID()};
  exchange.history.push(job,unrelated);
  const before=global;
  const stop=exchange.watchText([job],()=>{updates++;});
  const dispose=exchange.watchText([unrelated],()=>{other++;});
  const send=()=>exchange.receive(link,{kind:"delta",id:job.id,after:job.seq,seq:job.seq+1,delta:"abc",stages:["Read file"]});
  for(let n=0;n<100;n++)send();
  assert.equal(job.text,"abc".repeat(100));
  assert.equal(updates,100);
  assert.equal(other,0);
  assert.equal(global,before);
  assert.equal(exchange.textSnapshot([unrelated]),0);
  assert.equal(scheduled,1);
  stop(); dispose();
  send();
  assert.equal(updates,100);
  timer();
  assert.equal(writes,1);
});

test("graph activity pauses while hidden, serializes reads and disposes late results", async () => {
  let dispose, pending, timer, reads = 0, interval;
  const values = [];
  const document = new EventTarget();
  document.hidden = true;
  const { useQuery } = await load("../components/Panels/CodeGraphPanel/useCodeGraph", {
    document,
    window: {
      setTimeout(fn, delay) { timer = {fn, delay}; return 1; },
      clearTimeout() { timer = undefined; },
      setInterval(fn) { interval = fn; return 2; },
      clearInterval() { interval = undefined; },
    },
  }, {
    react: {
      useState: () => [undefined, value => values.push(value.value)],
      useEffect(setup) { dispose = setup(); },
    },
    "@tauri-apps/api/event": {},
    "@/lib/git-client": {
      graphPanel() {
        reads++;
        return new Promise((resolve, reject) => { pending = {resolve, reject}; });
      },
    },
  });
  function visibility(hidden) {
    document.hidden = hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  }
  function tick() {
    const next = timer;
    timer = undefined;
    next?.fn();
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  useQuery("A", {op:"activity"}, "1");
  tick();
  for (let i = 0; i < 240; i++) interval?.();
  assert.equal(reads, 0);
  assert.equal(timer, undefined);
  visibility(false);
  tick();
  assert.equal(reads, 1);
  assert.equal(timer, undefined);
  visibility(true);
  visibility(false);
  tick();
  assert.equal(reads, 1);
  pending.reject(new Error("offline"));
  await flush();
  assert.equal(values[0].unavailable, true);
  assert.equal(timer.delay, 2500);
  tick();
  pending.resolve({activity:[]});
  await flush();
  assert.equal(values[1].activity.length, 0);
  visibility(true);
  assert.equal(timer, undefined);
  visibility(false);
  tick();
  dispose();
  pending.resolve({activity:[{}]});
  await flush();
  visibility(true);
  visibility(false);
  tick();
  assert.equal(values.length, 2);
  assert.equal(reads, 3);
  assert.equal(timer, undefined);
});

test("graph status releases polling, ignores stale projects and recovers from failed reads", async () => {
  const values = [];
  const requests = [];
  let index = 0, dispose, notify, timer, releases = 0;
  const { useStatus } = await load("../components/Panels/CodeGraphPanel/useCodeGraph", {
    window: {
      setTimeout(fn) { timer = fn; return 1; },
      clearTimeout() { timer = undefined; },
    },
  }, {
    react: {
      useState() {
        const slot = index++;
        return [values[slot], value => { values[slot] = value; }];
      },
      useEffect(setup) { dispose = setup(); },
    },
    "@tauri-apps/api/event": {
      async listen(_, listener) { notify = listener; return () => releases++; },
    },
    "@/lib/git-client": {
      codeGraphStatus(project) {
        return new Promise((resolve, reject) => requests.push({project, resolve, reject}));
      },
    },
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  useStatus("A", 0);
  await flush();
  const old = requests.shift();
  dispose();
  index = 0;
  useStatus("B", 0);
  await flush();
  for (const state of ["waiting","indexing","updating","ready","stale","failed","disabled","ready"]) {
    const next = requests.shift();
    assert.equal(next.project, "B");
    next.resolve({state,project:"B"});
    await flush();
    assert.equal(values[0].state,state);
    assert.equal(!!timer, ["waiting","indexing","updating"].includes(state));
    (timer ?? notify)();
  }
  requests.shift().reject(new Error("offline"));
  await flush();
  assert.equal(values[0], undefined);
  assert.equal(values[1], true);
  notify();
  requests.shift().resolve({state:"ready",project:"B"});
  old.resolve({state:"ready",project:"A"});
  await flush();
  assert.equal(values[0].project, "B");
  assert.equal(values[1], false);
  dispose();
  await flush();
  assert.equal(releases, 2);
  assert.equal(timer, undefined);
});

test("completed turns without a closing reply receive an honest completion note", async () => {
  const { completionNote } = await load("agent-completion");
  const result = { kind: "result", turnId: "turn", result: { status: "done" } };
  const message = { kind: "message", turnId: "turn", text: "I will check this." };
  const tool = { kind: "tool", turnId: "turn", status: "completed" };
  assert.match(completionNote([message, tool, result], 2), /without a final summary/);
  assert.equal(completionNote([tool, message, result], 2), null);
  assert.match(completionNote([{ ...tool, status: "failed" }, result], 1), /reported a failure/);
  assert.match(completionNote([{ ...message, text: " " }, result], 1), /without a final summary/);
  assert.match(completionNote([{ ...message, turnId: "previous" }, result], 1), /without a final summary/);
  assert.match(completionNote([{ ...result, result: { status: "cancelled" } }], 0), /cancelled/);
  assert.equal(completionNote([{ ...result, result: { status: "error" } }], 0), null);
});

function clock() {
  let now = 200;
  let nextId = 0;
  const listeners = new Map();
  const timers = new Map();
  return {
    performance: { now: () => now },
    window: {
      addEventListener: (name, callback) => listeners.set(name, callback),
      setInterval: (callback) => { timers.set(++nextId, callback); return nextId; },
      clearInterval: (id) => timers.delete(id),
    },
    event(name) { listeners.get(name)?.(); },
    advance(ms) { now += ms; for (const callback of [...timers.values()]) callback(); },
    get timers() { return timers.size; },
  };
}

test("typing defers background work until quiet", async () => {
  const time = clock();
  const gate = await load("input-gate", time);
  gate.installInputGate();
  let runs = 0;
  time.event("keydown");
  gate.runWhenIdle(() => { runs += 1; });
  time.advance(100);
  assert.equal(runs, 0);
  time.advance(30);
  assert.equal(runs, 1);
  assert.equal(time.timers, 0);
});

test("continuous typing cannot starve work and cancelled work stays cancelled", async () => {
  const time = clock();
  const gate = await load("input-gate", time);
  gate.installInputGate();
  time.event("input");
  let runs = 0;
  gate.runWhenIdle(() => { runs += 1; });
  const cancel = gate.runWhenIdle(() => { runs += 100; });
  cancel();
  for (let tick = 0; tick < 11; tick += 1) {
    time.event("input");
    time.advance(100);
  }
  assert.equal(runs, 1);
  time.event("pointerdown");
  time.event("blur");
  time.advance(200);
  assert.equal(gate.inputBusy(), false);
});

test("document changes survive input deferral, coalesce overflow and reset on project switches", async () => {
  let timer, idle, timers = 0;
  const { documentChanges } = await load("runtime/document-changes", {
    window: {
      setTimeout(fn) { timer = fn; return ++timers; },
      clearTimeout() { timer = undefined; },
    },
  }, {
    "../input-gate": { runWhenIdle(fn) { idle = fn; return () => { idle = undefined; }; } },
  });
  const reads = [];
  const queue = documentChanges(paths => reads.push(paths && [...paths]));
  queue.append(["first"]);
  queue.append(["first", "second"]);
  timer();
  queue.append(["third"]);
  assert.equal(timers, 1);
  idle();
  assert.deepEqual(reads, [["first", "second", "third"]]);
  queue.append(Array.from({ length: 2049 }, (_, i) => String(i)));
  timer();
  queue.append(["another"]);
  idle();
  assert.equal(reads[1], null);
  queue.append(["stale"]);
  queue.reset();
  assert.equal(timer, undefined);
  queue.append(null);
  timer();
  queue.reset();
  assert.equal(idle, undefined);
  queue.append(["current"]);
  timer();
  idle();
  assert.deepEqual(reads[2], ["current"]);
});

test("watch leases survive rapid release/reacquire in order", async () => {
  const calls = [];
  let finishWatch;
  const firstWatch = new Promise((resolve) => { finishWatch = resolve; });
  let count = 0;
  const watches = await load("project-watch", {}, {
    "./paths": { projectKey: (path) => path.toLowerCase() },
    "./workbench-client": {
      watchProject: async () => { calls.push("watch"); if (++count === 1) await firstWatch; },
      unwatchProject: async () => { calls.push("unwatch"); },
    },
  });
  const first = watches.acquireProjectWatch("Project");
  first.release();
  first.release();
  const second = watches.acquireProjectWatch("project");
  finishWatch();
  await second.ready;
  assert.deepEqual(calls, ["watch"]);
  const third = watches.acquireProjectWatch("PROJECT");
  await third.ready;
  second.release();
  await Promise.resolve();
  assert.deepEqual(calls, ["watch"]);
  third.release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["watch", "unwatch"]);
});

test("a new watcher waits for native teardown already in progress", async () => {
  const calls = [];
  let finish;
  const watches = await load("project-watch", {}, {
    "./paths": { projectKey: path => path },
    "./workbench-client": {
      watchProject: async () => { calls.push("watch"); },
      unwatchProject: () => new Promise(resolve => { calls.push("unwatch"); finish = resolve; }),
    },
  });
  const first = watches.acquireProjectWatch("root");
  await first.ready;
  first.release();
  await new Promise(resolve => setImmediate(resolve));
  const second = watches.acquireProjectWatch("root");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ["watch", "unwatch"]);
  finish();
  await second.ready;
  assert.deepEqual(calls, ["watch", "unwatch", "watch"]);
  second.release();
  await new Promise(resolve => setImmediate(resolve));
  finish();
});

test("index workers keep processing after two failures and stop on workspace change", async () => {
  const { indexWatchedRoots } = await load("project-watch", {}, { "./paths": {}, "./workbench-client": {} });
  let active = 0, peak = 0;
  const results = await indexWatchedRoots(["a", "b", "c", "d"], () => true, async root => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (root < "c") throw new Error(root);
    return root;
  });
  assert.equal(peak, 2);
  assert.equal(results.errors.length, 2);
  assert.deepEqual([...results.indexed].sort(), ["c", "d"]);
  let current = true;
  const cancelled = await indexWatchedRoots(["a", "b", "c"], () => current, async root => {
    current = false;
    return root;
  });
  assert.deepEqual([...cancelled.indexed], ["a"]);
});

test("watch failure can be released and retried", async () => {
  let attempts = 0;
  const watches = await load("project-watch", {}, {
    "./paths": { projectKey: (path) => path },
    "./workbench-client": {
      watchProject: async () => { if (++attempts === 1) throw new Error("missing folder"); },
      unwatchProject: async () => {},
    },
  });
  const first = watches.acquireProjectWatch("project");
  await assert.rejects(first.ready, /missing folder/);
  first.release();
  const second = watches.acquireProjectWatch("project");
  await second.ready;
  second.release();
  assert.equal(attempts, 2);
});

test("interaction history is bounded and reports p95", async () => {
  let now = 0;
  const metrics = await load("interaction-metrics", {
    performance: { now: () => now },
    requestAnimationFrame: (callback) => callback(),
    setTimeout: (callback) => callback(),
  });
  for (let duration = 1; duration <= 130; duration += 1) {
    metrics.beginInteraction("typing");
    now += duration;
    metrics.finishInteraction("typing");
  }
  const result = metrics.interactionMetrics().typing;
  assert.equal(result.count, 120);
  assert.equal(result.p95Ms, 124);
  assert.equal(result.maxMs, 130);
  metrics.clearInteractionMetrics();
  assert.equal(Object.keys(metrics.interactionMetrics()).length, 0);
});

async function documentHarness(readTextFile) {
  const store = {
    docs: {},
    setDoc(path, patch) { this.docs[path] = { path, dirty: false, ...this.docs[path], ...patch }; },
    dropDoc(path) { delete this.docs[path]; },
  };
  const models = new Map();
  const documents = await load("monaco/documents", { window: { clearTimeout() {} } }, {
    "../stores/editor": { useEditor: { getState: () => store }, isExternalFile: (_, path) => path.startsWith("/") },
    "../stores/settings": { useSettings: { getState: () => ({ editor: { autoSave: "off" } }) } },
    "../paths": { filePath: (project, path) => path.startsWith("/") ? path : `${project}/${path}`, isImagePath: () => false, isPdfPath: () => false },
    "../tree": { messageOf: (error) => error.message },
    "../workbench-client": {
      readTextFile: readTextFile ?? (async () => ({ text: "saved", eol: "lf", encoding: "utf8", mtimeMs: 1 })),
      statPath: async () => ({ exists: true, mtimeMs: 1 }),
    },
    "../lsp/manager": { attachModel() {}, switchProject() {}, filesChanged() {} },
    "./errors": { trackErrors: () => () => {} },
    "./missing-imports": { refreshMissingImports() {} },
    "./setup": {
      setupMonaco() {},
      monaco: {
        Uri: { file: (path) => ({ toString: () => path, with: ({ query }) => `${path}?${query}` }) },
        editor: {
          EndOfLineSequence: { LF: 0, CRLF: 1 },
          getModel: (uri) => models.get(String(uri)),
          createModel(text, language, uri) {
            let disposed = false;
            let version = 1;
            const model = {
              getValue: () => text,
              getValueLength: () => text.length,
              setEOL() {},
              getAlternativeVersionId: () => version,
              edit() { version += 1; },
              onDidChangeContent: () => ({ dispose() {} }),
              getLanguageId: () => "text",
              dispose() { disposed = true; models.delete(String(uri)); },
              isDisposed: () => disposed,
            };
            models.set(String(uri), model);
            return model;
          },
        },
      },
    },
  });
  return {
    documents, store,
    switchProject(project) { documents.switchDocumentsProject(project); store.docs = {}; },
  };
}

test("temporary models never share the home project's cached model or survive switching away", async () => {
  const app = await documentHarness();
  app.switchProject("/home");
  const home = await app.documents.loadDocument("/home", "file.ts");
  app.switchProject("/other");
  const temporary = await app.documents.loadDocument("/other", "/home/file.ts");
  assert.ok(temporary);
  assert.notEqual(temporary, home);
  app.switchProject("/home");
  assert.equal(temporary.isDisposed(), true);
  assert.equal(home.isDisposed(), false);
  assert.deepEqual(Object.keys(app.documents.cachedDocsForProject("/other")), []);
});

test("recent clean models survive a project round trip and older projects are evicted", async () => {
  const app = await documentHarness();
  app.switchProject("alpha");
  const alpha = await app.documents.loadDocument("alpha", "file.ts");
  app.switchProject("beta");
  const beta = await app.documents.loadDocument("beta", "file.ts");
  app.switchProject("alpha");
  assert.equal(await app.documents.loadDocument("alpha", "file.ts"), alpha);
  assert.equal(app.store.docs["file.ts"].status, "ready");
  app.switchProject("gamma");
  assert.equal(beta.isDisposed(), true);
  assert.equal(alpha.isDisposed(), false);
});

test("a failed file read from an old project cannot overwrite the new project", async () => {
  let rejectRead;
  const pending = new Promise((resolve, reject) => { rejectRead = reject; });
  const app = await documentHarness(() => pending);
  app.switchProject("alpha");
  const read = app.documents.loadDocument("alpha", "file.ts");
  app.switchProject("beta");
  app.store.setDoc("file.ts", { status: "ready" });
  rejectRead(new Error("old read failed"));
  await read;
  assert.equal(app.store.docs["file.ts"].status, "ready");
});

test("deleting a tab during its first read cannot restore a deleted document", async () => {
  let finish;
  const app = await documentHarness(() => new Promise(resolve => { finish = resolve; }));
  app.switchProject("alpha");
  const read = app.documents.loadDocument("alpha", "file.ts");
  app.documents.disposeDocument("alpha", "file.ts");
  finish({ text: "before deletion", eol: "lf", encoding: "utf8", mtimeMs: 1 });
  assert.equal(await read, null);
  assert.equal(app.store.docs["file.ts"], undefined);
});

test("discarded dirty models are not revived by the cache", async () => {
  const app = await documentHarness();
  app.switchProject("alpha");
  const model = await app.documents.loadDocument("alpha", "file.ts");
  app.store.setDoc("file.ts", { dirty: true });
  app.switchProject("beta");
  assert.equal(model.isDisposed(), true);
});

test("disk revalidation does not overwrite typing during the read", async () => {
  let finishRead;
  let reads = 0;
  const app = await documentHarness(async () => {
    if (++reads === 1) return { text: "saved", eol: "lf", encoding: "utf8", mtimeMs: 1 };
    return new Promise((resolve) => { finishRead = resolve; });
  });
  app.switchProject("alpha");
  const model = await app.documents.loadDocument("alpha", "file.ts");
  const reload = app.documents.reloadDocument("alpha", "file.ts");
  model.edit();
  app.store.setDoc("file.ts", { dirty: true });
  finishRead({ text: "disk change", eol: "lf", encoding: "utf8", mtimeMs: 2 });
  await reload;
  assert.equal(app.store.docs["file.ts"].dirty, true);
  assert.equal(app.store.docs["file.ts"].diskChanged, true);
});

function terminalHarness() {
  const listeners = new Map();
  let nextFrame = 0;
  const frames = new Map();
  const globals = {
    window: { setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), clearTimeout },
    atob: (value) => Buffer.from(value, "base64").toString("binary"),
    TextEncoder,
    Uint8Array,
    requestAnimationFrame(callback) {
      const id = ++nextFrame;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    },
  };
  return {
    globals,
    dependencies: {
      "@tauri-apps/api/event": {
        listen: async (event, handler) => {
          listeners.set(event, handler);
          return () => listeners.delete(event);
        },
      },
    },
    emit(event, payload) {
      listeners.get(event)?.({ payload });
    },
    flushOneFrame() {
      const first = frames.entries().next();
      if (first.done) return false;
      const [id, callback] = first.value;
      frames.delete(id);
      callback(performance.now());
      return true;
    },
    get pendingFrames() {
      return frames.size;
    },
  };
}

test("terminal startup retries only failed listeners and shares concurrent opens", async () => {
  for (const failed of ["terminal-data", "terminal-exit"]) {
    const h = terminalHarness();
    const api = h.dependencies["@tauri-apps/api/event"];
    const register = api.listen;
    const calls = [];
    api.listen = async (name, callback) => {
      const first = !calls.includes(name);
      calls.push(name);
      if (name === failed && first) throw new Error("bridge unavailable");
      return register(name, callback);
    };
    const output = await load("terminal-output", h.globals, h.dependencies);
    const first = output.startTerminalOutput();
    assert.equal(first, output.startTerminalOutput());
    await assert.rejects(first, /bridge unavailable/);
    await Promise.all(Array.from({ length: 30 }, () => output.startTerminalOutput()));
    assert.deepEqual(calls, ["terminal-data", "terminal-exit", failed]);
    const events = [];
    output.subscribeTerminalOutput(8, bytes => events.push(Buffer.from(bytes).toString()));
    output.subscribeTerminalExit(8, code => events.push(code));
    h.emit("terminal-data", {id: 8, data: Buffer.from("ok").toString("base64")});
    h.flushOneFrame();
    h.emit("terminal-exit", {id: 8, code: 0});
    assert.deepEqual(events, ["ok", 0]);
  }
});

test("split terminals share frame capacity and preserve every byte", async () => {
  const h = terminalHarness();
  const output = await load("terminal-output", h.globals, h.dependencies);
  await output.startTerminalOutput();
  const received = [[], []];
  for (const id of [1, 2]) {
    output.subscribeTerminalOutput(id, bytes => received[id - 1].push(Buffer.from(bytes)));
    h.emit("terminal-data", { id, data: Buffer.alloc(100000, id).toString("base64") });
  }
  h.flushOneFrame();
  assert.deepEqual(received.map(parts => parts[0].length), [32768, 32768]);
  while (h.flushOneFrame()) {}
  for (const id of [1, 2]) assert.deepEqual(Buffer.concat(received[id - 1]), Buffer.alloc(100000, id));
});

test("tiny terminal writes replay in bounded batches after detaching", async () => {
  const h = terminalHarness();
  const output = await load("terminal-output", h.globals, h.dependencies);
  await output.startTerminalOutput();
  const detach = output.subscribeTerminalOutput(7, () => assert.fail("stale renderer"));
  const expected = Buffer.from(Array.from({length: 4097}, (_, i) => i % 251));
  for (const byte of expected) h.emit("terminal-data", {id: 7, data: Buffer.from([byte]).toString("base64")});
  detach();
  assert.equal(h.pendingFrames, 0);
  const parts = [];
  output.subscribeTerminalOutput(7, bytes => parts.push(Buffer.from(bytes)));
  h.flushOneFrame();
  assert.equal(parts[0].length, 512);
  while (h.flushOneFrame()) {}
  assert.deepEqual(Buffer.concat(parts), expected);
});

test("long selections resume at either budget without dropping or reordering output", async () => {
  for (const [count, size] of [[4096, 1], [16, 32768]]) {
    const h = terminalHarness();
    const output = await load("terminal-output", h.globals, h.dependencies);
    await output.startTerminalOutput();
    const received = [], expected = [];
    output.subscribeTerminalOutput(3, bytes => received.push(Buffer.from(bytes)));
    const emit = bytes => {
      expected.push(bytes);
      h.emit("terminal-data", { id: 3, data: bytes.toString("base64") });
    };
    emit(Buffer.from("before"));
    output.holdTerminalOutput(3, true);
    for (let i = 0; i < count; i++) {
      if (i < count - 1) assert.equal(h.pendingFrames, 0);
      emit(Buffer.alloc(size, i % 251));
    }
    assert.equal(h.pendingFrames, 1);
    emit(Buffer.from("after"));
    output.holdTerminalOutput(3, false);
    while (h.flushOneFrame()) {}
    assert.deepEqual(Buffer.concat(received), Buffer.concat(expected));
  }
});

test("terminal output budgets large bursts across frames", async () => {
  const harness = terminalHarness();
  const output = await load("terminal-output", harness.globals, harness.dependencies);
  await output.startTerminalOutput();
  const chunks = [];
  const unsubscribe = output.subscribeTerminalOutput(1, (bytes) => chunks.push(bytes.length), { visible: true });
  const large = Buffer.alloc(150 * 1024, 65).toString("base64");
  harness.emit("terminal-data", { id: 1, data: large });
  assert.equal(chunks.length, 0);
  assert.equal(harness.flushOneFrame(), true);
  assert.equal(chunks[0], 64 * 1024);
  assert.equal(harness.pendingFrames, 1);
  while (harness.flushOneFrame()) {}
  assert.equal(chunks.reduce((sum, n) => sum + n, 0), 150 * 1024);
  unsubscribe();
  output.clearTerminalQueue(1);
});

test("hidden terminals buffer output, inspect ready patterns, and cap backlog", async () => {
  const harness = terminalHarness();
  const output = await load("terminal-output", harness.globals, harness.dependencies);
  await output.startTerminalOutput();
  const delivered = [];
  const inspected = [];
  const unsubscribe = output.subscribeTerminalOutput(2, (bytes) => delivered.push(Buffer.from(bytes).toString("utf8")), {
    visible: false,
    onInspect: (bytes) => inspected.push(Buffer.from(bytes).toString("utf8")),
  });
  // First 400KB, then another 300KB (> 512KB hidden cap) so earliest chunk is trimmed.
  harness.emit("terminal-data", { id: 2, data: Buffer.from("A".repeat(400 * 1024)).toString("base64") });
  harness.emit("terminal-data", { id: 2, data: Buffer.from("READY:" + "B".repeat(300 * 1024)).toString("base64") });
  assert.equal(delivered.length, 0);
  assert.equal(harness.pendingFrames, 0);
  assert.equal(inspected.length, 2);
  assert.match(inspected[1], /^READY:/);

  output.setTerminalVisible(2, true);
  while (harness.flushOneFrame()) {}
  const combined = delivered.join("");
  assert.match(combined, /earlier output trimmed while hidden/);
  assert.ok(!combined.includes("A".repeat(1000)));
  assert.ok(combined.includes("READY:"));
  unsubscribe();
  output.clearTerminalQueue(2);
});

test("shared terminal exit listener delivers early and live exits", async () => {
  const harness = terminalHarness();
  const output = await load("terminal-output", harness.globals, harness.dependencies);
  await output.startTerminalOutput();
  harness.emit("terminal-exit", { id: 9, code: 0 });
  let earlyCode = null;
  const stopEarly = output.subscribeTerminalExit(9, (code) => { earlyCode = code; });
  assert.equal(earlyCode, 0);
  stopEarly();

  let liveCode = null;
  const stopLive = output.subscribeTerminalExit(10, (code) => { liveCode = code; });
  harness.emit("terminal-exit", { id: 10, code: 2 });
  assert.equal(liveCode, 2);
  stopLive();
  output.clearTerminalQueue(9);
  output.clearTerminalQueue(10);
});

test("disable-input-suggestions uses focusin instead of MutationObserver", async () => {
  class FakeElement {
    constructor(tag) {
      this.tag = tag;
      this.attrs = new Map();
      this.parent = null;
    }
    setAttribute(key, value) { this.attrs.set(key, value); }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (selector === "form" && cur instanceof FakeForm) return cur;
        cur = cur.parent;
      }
      return null;
    }
  }
  class FakeForm extends FakeElement { constructor() { super("form"); this.autocomplete = ""; } }
  class FakeInput extends FakeElement { constructor(type = "text") { super("input"); this.type = type; this.autocomplete = ""; this.spellcheck = true; } }
  class FakeTextArea extends FakeElement { constructor() { super("textarea"); this.autocomplete = ""; this.spellcheck = true; } }

  const listeners = new Map();
  let observerUsed = false;
  const globals = {
    window: {},
    Element: FakeElement,
    HTMLFormElement: FakeForm,
    HTMLInputElement: FakeInput,
    HTMLTextAreaElement: FakeTextArea,
    MutationObserver: class { constructor() { observerUsed = true; } observe() { observerUsed = true; } },
    document: {
      querySelectorAll: () => [],
      addEventListener: (name, cb, capture) => listeners.set(`${name}:${Boolean(capture)}`, cb),
    },
  };
  const mod = await load("disable-input-suggestions", globals);
  mod.installDisableInputSuggestions();
  assert.equal(observerUsed, false);
  const focusin = listeners.get("focusin:true");
  assert.equal(typeof focusin, "function");

  const form = new FakeForm();
  const input = new FakeInput("text");
  input.parent = form;
  focusin({ target: input });
  assert.equal(input.autocomplete, "off");
  assert.equal(input.spellcheck, false);
  assert.equal(input.attrs.get("data-1p-ignore"), "true");
  assert.equal(form.autocomplete, "off");
});

test("finished turns collapse into a run summary and live turns stay open", async () => {
  const { groupTranscript } = await load("agent-transcript-rows");
  const user = { kind: "user", id: "u1", turnId: "t1", text: "Do the work", context: [], media: [], at: 0 };
  const tool = { kind: "tool", id: "tool1", turnId: "t1", title: "Edit", toolKind: "edit", status: "completed", locations: [], content: [], rawInput: null, rawOutput: null };
  const message = { kind: "message", id: "m1", turnId: "t1", text: "Finished the edit." };
  const result = { kind: "result", id: "r1", turnId: "t1", result: { status: "done" }, prompt: "Do the work", context: [], media: [], durationMs: 12 };
  const liveUser = { kind: "user", id: "u2", turnId: "t2", text: "Continue", context: [], media: [], at: 1 };
  const liveMessage = { kind: "message", id: "m2", turnId: "t2", text: "Working" };
  const rows = groupTranscript([user, tool, message, result, liveUser, liveMessage]);
  assert.equal(rows[0].kind, "item");
  assert.equal(rows[0].item.id, "u1");
  assert.equal(rows[1].kind, "run");
  assert.equal(rows[1].hasSummary, true);
  assert.equal(rows[1].detailCount, 1);
  assert.equal(rows[2].kind, "item");
  assert.equal(rows[2].item.id, "u2");
  assert.equal(rows[3].kind, "item");
  assert.equal(rows[3].item.id, "m2");
});

test("transcript groups adjacent calls within a turn and labels individual tools", async () => {
  const { groupTranscript, toolLabel } = await load("agent-transcript-rows");
  const tool = { kind: "tool", id: "a", turnId: "t", title: "Tool call", toolKind: "read", locations: [], rawInput: { path: "app.ts" } };
  const items = [
    { kind: "user", turnId: "t", id: "u" },
    tool, { ...tool, id: "b" },
    { kind: "message", turnId: "t", id: "m", text: "Checking" },
    { ...tool, id: "c" }, { ...tool, id: "d", turnId: "next" },
  ];
  const rows = groupTranscript(items);
  assert.deepEqual(Array.from(rows, row => row.items?.length ?? row.kind), ["item", 2, "item", 1, 1]);
  const mixed = groupTranscript([
    { kind: "user", turnId: "t", id: "u" },
    { kind: "thought", turnId: "t", id: "th", text: "plan" },
    tool, { ...tool, id: "b" },
    { kind: "thought", turnId: "t", id: "th2", text: "next" },
  ]);
  assert.equal(mixed[1].kind, "activity");
  assert.equal(mixed[1].items.length, 4);
  const details = groupTranscript(items, 1, 4);
  assert.equal(details[0].items.length, 2);
  assert.equal(details[1].index, 3);
  assert.equal(details.length, 2);
  assert.equal(toolLabel(tool), "Read · app.ts");
  assert.equal(toolLabel({ ...tool, title: "Read app.ts" }), "Read app.ts");
});

test("the transcript window keeps a small overscan around the visible rows", async () => {
  const { transcriptWindow, transcriptOffset, findTranscriptRow, TRANSCRIPT_OVERSCAN } = await load("agent-transcript-rows");
  const heights = Array.from({ length: 20 }, () => 40);
  const windowed = transcriptWindow(heights, 200, 80, TRANSCRIPT_OVERSCAN, 0);
  assert.equal(windowed.start, 0);
  assert.ok(windowed.end > 5);
  assert.equal(windowed.padTop, 0);
  assert.ok(windowed.padBottom > 0);
  const later = transcriptWindow(heights, 400, 80, 2, 0);
  assert.ok(later.start >= 7);
  assert.ok(later.start < 12);
  assert.equal(later.padTop, transcriptOffset(heights, later.start, 0));
  const items = [
    { kind: "user", id: "u1", turnId: "t1", text: "alpha", context: [], media: [], at: 0 },
    { kind: "message", id: "m1", turnId: "t1", text: "Needle in the reply" },
  ];
  const rows = items.map((item, index) => ({ kind: "item", key: item.id, item, index, showCompletionNote: true }));
  assert.equal(findTranscriptRow(items, rows, "needle", false), 1);
  assert.equal(findTranscriptRow(items, rows, "missing", false), -1);
});

test("monaco view-state isolates scroll and cursor state per project", async () => {
  const vs = await load("monaco/view-state");
  const alphaState = { cursorState: [{ position: { lineNumber: 12, column: 3 } }] };
  const betaState = { cursorState: [{ position: { lineNumber: 45, column: 8 } }] };
  vs.writeViewState("alpha", "src/app.ts", alphaState);
  vs.writeViewState("beta", "src/app.ts", betaState);
  assert.equal(vs.readViewState("alpha", "src/app.ts"), alphaState);
  assert.equal(vs.readViewState("beta", "src/app.ts"), betaState);
  vs.moveViewState("alpha", "src/app.ts", "src/moved.ts");
  assert.equal(vs.readViewState("alpha", "src/app.ts"), null);
  assert.equal(vs.readViewState("alpha", "src/moved.ts"), alphaState);
  assert.equal(vs.readViewState("beta", "src/app.ts"), betaState);
  vs.dropViewState("alpha", "src/moved.ts");
  assert.equal(vs.readViewState("alpha", "src/moved.ts"), null);
  assert.equal(vs.readViewState("beta", "src/app.ts"), betaState);
});

test("cachedDocsForProject hydrates clean docs and project switches do not clobber entry.doc", async () => {
  const app = await documentHarness();
  app.switchProject("alpha");
  const alphaModel = await app.documents.loadDocument("alpha", "file.ts");
  assert.ok(alphaModel);
  app.switchProject("beta");
  app.switchProject("alpha");
  const cached = app.documents.cachedDocsForProject("alpha");
  assert.equal(cached["file.ts"]?.status, "ready");
  assert.equal(cached["file.ts"]?.dirty, false);
  // Leaving alpha without re-populating store.docs must preserve cached entry.doc.
  app.switchProject("beta");
  assert.equal(alphaModel.isDisposed(), false);
  const stillCached = app.documents.cachedDocsForProject("alpha");
  assert.equal(stillCached["file.ts"]?.status, "ready");
});


test("layout showTool is a no-op when tool is already open and active outside zen", async () => {
  const sets = [];
  const create = (initializer) => {
    let state = {};
    const set = (patch) => {
      sets.push(patch);
      state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
    };
    const get = () => state;
    state = initializer(set, get);
    return { getState: get, setState: set };
  };
  const { useLayout } = await load("stores/layout", {}, {
    zustand: { create },
    "../sidekick-navigation": await load("sidekick-navigation"),
    "../workspace-state": {
      flushWorkspaceState: async () => {},
      readState: (key, fallback) => key === "layout" ? {
        left: { active: "explorer", open: true, width: 350, order: ["explorer","scm"] },
        right: { active: "search", open: false, width: 390, order: ["search","sidekick"] },
      } : fallback,
      writeState: () => {},
    },
  });
  useLayout.getState().hydrate();
  sets.length = 0;
  const { left, right } = useLayout.getState();
  assert.equal(left.width, 350);
  assert.equal(right.width, 390);
  assert.equal(right.open, false);
  assert.equal(right.active, "search");
  assert.equal(left.order.filter(tool => tool === "codeGraph").length, 1);
  assert.equal(right.order.includes("codeGraph"), false);
  useLayout.getState().showTool("scm");
  const countAfterFirst = sets.length;
  assert.equal(countAfterFirst, 1);
  const refAfterFirst = useLayout.getState().left;
  useLayout.getState().showTool("scm");
  assert.equal(sets.length, countAfterFirst);
  assert.equal(useLayout.getState().left, refAfterFirst);
  useLayout.getState().update({ zen: true });
  const beforeZenShow = sets.length;
  useLayout.getState().showTool("scm");
  assert.equal(sets.length, beforeZenShow + 1);
  assert.equal(useLayout.getState().zen, false);
  useLayout.getState().showTool("explorer");
  assert.equal(useLayout.getState().left.active, "explorer");
  useLayout.getState().showTool("codeGraph");
  assert.equal(useLayout.getState().left.active, "codeGraph");
});

test("terminal selection, suspension and replay preserve order and inspect readiness once", async () => {
  const h = terminalHarness();
  const output = await load("terminal-output", h.globals, h.dependencies);
  await output.startTerminalOutput();
  const emit = text => h.emit("terminal-data", {id: 9, data: Buffer.from(text).toString("base64")});
  const writes = [], inspected = [];
  emit("a");
  output.subscribeTerminalOutput(9, bytes => writes.push(Buffer.from(bytes).toString()), {
    onInspect: bytes => inspected.push(Buffer.from(bytes).toString()),
  });
  emit("b");
  output.holdTerminalOutput(9, true);
  emit("c");
  while (h.flushOneFrame()) {}
  assert.deepEqual(writes, []);
  output.setTerminalVisible(9, false);
  emit("d");
  output.setTerminalVisible(9, true);
  emit("e");
  while (h.flushOneFrame()) {}
  assert.equal(writes.join(""), "abcde");
  assert.equal(inspected.join(""), "abcde");
  output.clearTerminalQueue(9);
});

test("inactive Monaco cache keeps recently used models and oversized files do not consume the budget", async () => {
  const app = await documentHarness(async (_, path) => ({
    text: path === "huge" ? "h".repeat(4000001) : "x", eol: "lf", encoding: "utf8", mtimeMs: 1,
  }));
  app.switchProject("alpha");
  for (let i = 0; i < 40; i++) await app.documents.loadDocument("alpha", String(i));
  const first = app.documents.documentModel("alpha", "0");
  const huge = await app.documents.loadDocument("alpha", "huge");
  assert.equal(huge.isDisposed(), false);
  app.switchProject("beta");
  const retained = app.documents.cachedDocsForProject("alpha");
  assert.equal(Object.keys(retained).length, 32);
  assert.equal(huge.isDisposed(), true);
  assert.equal(first.isDisposed(), false);
  assert.equal(retained["1"], undefined);
  app.switchProject("alpha");
  assert.equal(await app.documents.loadDocument("alpha","0"), first);
});

test("large document autocomplete only samples bounded ranges", async () => {
  const api = await load("inline-completion");
  let chars = 0;
  const read = (start, end) => { chars += end - start; return "x".repeat(end-start); };
  const code = api.completionContext(read, 500000, 1000000);
  api.completionHints(read, 500000, code);
  assert.ok(chars <= 14000);
});

test("Monaco routes only focused, eligible completions and releases the provider on disposal", async () => {
  const events = new Map(), actions = new Map(), calls = [], commands = [];
  const disposable = { dispose() {} };
  let provider, ignored = false, focused = true, released = 0, ignoreChanged;
  const monaco = {
    editor: { EditorOption: { readOnly: 0 } },
    languages: {
      InlineCompletionTriggerKind: { Explicit: 1 },
      registerInlineCompletionsProvider(_, value) {
        provider = value;
        return { dispose() { released++; } };
      },
    },
    Range: { fromPositions: (start, end) => ({ start, end }) },
    KeyCode: { Tab: 2, Escape: 9, Backslash: 18 }, KeyMod: { Alt: 512 },
  };
  const api = await load("monaco/inline-completion", { performance }, {
    "./setup": { monaco },
    "@tauri-apps/api/event": { listen: async (_, cb) => { ignoreChanged = cb; return () => {}; } },
    "../paths": { projectKey: s => s, fileName: s => s.split("/").pop() },
    "../git-client": { suggestionIgnored: async () => ignored },
    "../completion-log": { logCompletion: () => 1, updateCompletion() {}, finishCompletion() {} },
    "../inline-completion": await load("inline-completion", { AbortController, setTimeout, clearTimeout, queueMicrotask }),
    "../ai-chat-gateway": {
      cursorInstructions: "cursor", completionInstructions: "manual",
      completeCode: async (_, prompt, tokens, signal, instructions) => {
        calls.push({ tokens, signal, instructions });
        if (calls.length === 3) await pending.promise;
        return { raw: JSON.parse(prompt).manual ? '{"find":"user","insert":"profile"}' : '{"insert":"name"}' };
      },
    },
  });
  const pending = Promise.withResolvers();
  const model = {
    uri: { fsPath: "/app/main.ts" }, getLanguageId: () => "typescript",
    getOptions: () => ({ insertSpaces: true, tabSize: 2 }), getEOL: () => "\n",
    getValueLength: () => 5, getVersionId: () => 1, isDisposed: () => false,
    getOffsetAt: () => 5, getPositionAt: i => i,
    getValueInRange: range => "user.".slice(range.start, range.end),
  };
  const position = { lineNumber: 1, column: 6, equals: p => p === position };
  const editor = {
    getModel: () => model, hasTextFocus: () => focused, getPosition: () => position,
    getSelections: () => [{}], getSelection: () => ({ isEmpty: () => true }), getOption: () => false,
    addAction(action) { actions.set(action.keybindings[0], action); return disposable; },
    trigger(_, command) { commands.push(command); },
  };
  for (const name of ["Dispose", "ChangeCursorSelection", "ChangeModelContent", "ChangeModel",
    "ChangeModelLanguage", "CompositionStart", "BlurEditorText", "KeyDown"]) {
    editor["onDid" + name] = cb => {
      events.set(name, cb);
      return { dispose() { events.delete(name); } };
    };
  }
  editor.onKeyDown = editor.onDidKeyDown;
  const detach = api.attachCompletions(editor, "/app", {
    completionEnabled: true, completionModel: "mock", completionDelay: 100,
    completionTokens: 256, completionMultiline: true,
  });
  const ask = (triggerKind = 0) => provider.provideInlineCompletions(model, position, { triggerKind },
    { onCancellationRequested: () => disposable });
  assert.equal((await ask()).items[0].insertText, "name");
  assert.equal(calls[0].instructions, "cursor");
  assert.equal(calls[0].tokens, 128);
  actions.get(2).run(editor);
  events.get("KeyDown")({ keyCode: 9 });
  assert.equal(await ask(), undefined);
  actions.get(530).run(editor);
  assert.deepEqual(commands, ["editor.action.inlineSuggest.commit", "editor.action.inlineSuggest.trigger"]);
  assert.equal((await ask(1)).items[0].isInlineEdit, true);
  assert.equal(calls[1].instructions, "manual");
  ignored = true;
  assert.equal(await ask(), undefined);
  ignoreChanged({payload: "/app"});
  assert.equal(await ask(1), undefined);
  assert.equal(calls.length, 2);
  ignored = false;
  const late = ask(1);
  await new Promise(resolve => setImmediate(resolve));
  focused = false;
  events.get("BlurEditorText")();
  assert.ok(calls[2].signal.aborted);
  pending.resolve();
  assert.equal(await late, undefined);
  assert.equal(await ask(), undefined);
  events.get("Dispose")();
  detach();
  assert.equal(events.size, 0);
  assert.equal(released, 1);
});
