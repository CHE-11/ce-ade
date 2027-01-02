import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import ts from "../../../node_modules/typescript/lib/typescript.js";

async function load(file, globals = {}, imports = {}) {
  const source = await readFile(new URL("../" + file + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: key => imports[key], ...globals });
  return exports;
}

test("Git watcher coalesces edits, retries busy checks and resets across projects", async () => {
  let now = 0, timer, idle, finish;
  const { gitChanges } = await load("runtime/git-changes", {
    performance: { now: () => now },
    window: {
      setTimeout(fn, delay) {
        assert.equal(timer, undefined);
        timer = { fn, delay };
        return 1;
      },
      clearTimeout() { timer = undefined; },
    },
  }, {
    "../input-gate": { runWhenIdle(fn) { idle = fn; return () => { idle = undefined; }; } },
  });
  const changes = gitChanges(() => new Promise(resolve => { finish = resolve; }));
  function start(delay) {
    assert.equal(timer.delay, delay);
    now += delay;
    const { fn } = timer;
    timer = undefined;
    fn();
    const run = idle;
    idle = undefined;
    return run();
  }
  changes.schedule();
  changes.schedule();
  const first = start(100);
  now += 300;
  for (let i = 0; i < 100; i++) changes.schedule();
  assert.equal(timer, undefined);
  finish();
  await first;
  const followUp = start(900);
  finish("retry");
  await followUp;
  const retry = start(1200);
  changes.schedule();
  changes.reset();
  finish("retry");
  await retry;
  assert.equal(timer, undefined);
  changes.schedule();
  const fresh = start(100);
  finish();
  await fresh;
  assert.equal(timer, undefined);
});

test("chat mentions read only the transcript suffix and preserve exact truncation", async () => {
  const { formatChatTranscript } = await load("agent-mentions");
  let reads = 0;
  const items = Array.from({ length: 10000 }, () => ({
    kind: "message", get text() { reads++; return "x".repeat(1000); },
  }));
  items.push({ kind: "tool", text: "ignored" }, { kind: "user", text: " last " });
  const expected = ("Assistant:\n" + "x".repeat(1000) + "\n\n").repeat(16) + "User:\nlast";
  assert.equal(formatChatTranscript(items), expected.slice(-16000));
  assert.equal(reads, 16);
  reads = 0;
  const longer = ("Assistant:\n" + "x".repeat(1000) + "\n\n").repeat(20) + "User:\nlast";
  assert.equal(formatChatTranscript(items, 20000), longer.slice(-20000));
  assert.equal(reads, 20);
});

test("agent mentions exclude chats from search and retain distinct saved chat identities", async () => {
  const m = await load("agent-mentions", {}, {
    "./paths": { fileName: text => text },
    "./markdown-fences": await load("markdown-fences"),
  });
  const chat = { title: "Build review: @work", session: "secret", get messages() { assert.fail("read chat contents"); } };
  assert.equal(m.suggestFilters("").some(filter => filter.id === "chat"), false);
  assert.equal(m.suggestFilters("chat").length, 0);
  assert.equal(m.parseMention("see @chats:build").filter, null);
  assert.equal(m.parseMention("see @chat:build").filter, null);
  const token = m.chatMentionToken("codex", chat.session, chat.title, "one");
  assert.notEqual(token, m.chatMentionToken("codex", chat.session, chat.title, "two"));
  assert.equal(m.mentionTokenLabel(token).label, chat.title);
  assert.equal(m.mentionSpans("see @" + token + " now")[0].token, token);
  assert.equal(m.contextMentionToken({ path: token, chat: { mention: true, project: "p" } }), token);
  assert.equal(m.parseChatMention("chat:codex:old").session, "old");
});

test("AI Chat skips standing skills and only reads skills named in the current draft", async () => {
  const fences = await load("markdown-fences");
  const plugins = [];
  const skills = ["review", "team"].map(name => ({ name, id:name, folder:name, description:"", hasSkillFile:true }));
  const { attachmentsForChatSend } = await load("ai-chat-mentions", {}, {
    "./markdown-fences": fences,
    "./agent-mentions": await load("agent-mentions", {}, { "./markdown-fences": fences }),
    "./agent-slash": await load("agent-slash", {}, {
      "./markdown-fences": fences, "./agent-work-modes": { WORK_MODES: [{}, { label:"mode" }], workModeOf: () => ({ id: "agent", label: "Agent", hint: "" }) }, "./agent-modes": { allModes: () => [{ id: "plan", slash: "plan", hidden: false }, { id: "ask", slash: "ask", hidden: false }, { id: "swarm", slash: "swarm", hidden: false }, { id: "cheap", slash: "cheap", hidden: false }] },
    }),
    "./stores/skills": {
      skillsCatalog: () => skills,
      invokedSkillsPrompt: async (_, selected) => selected.map(skill => skill.name).join(","),
    },
    "./git-client": { pluginContext: async (_, agent, text) => { plugins.push([agent, text]); return "plugin"; } },
  });
  const send = text => attachmentsForChatSend(text, "one", [{path:"skill:attached", selection:"previous"}]);
  assert.equal((await send("review this /review/file")).length, 0);
  assert.equal((await send("~~~\n/review @skill:team/tools:check\n~~~")).length, 0);
  assert.equal((await send("@skill:review /review"))[0].selection, "review");
  assert.equal((await send("/team"))[0].selection, "team");
  assert.equal((await send("continue")).length, 0);
  assert.equal((await send("run @skill:team/tools:check"))[0].selection, "plugin");
  assert.deepEqual(plugins, [["aichat", "@skill:team/tools:check"]]);
});

test("sending a chat mention waits for history and ignores a switched project", async () => {
  let finish;
  const state = {
    project: "one", states: {},
    prepareSession: () => new Promise(resolve => { finish = resolve; }),
  };
  const { attachmentsForChatSend } = await load("ai-chat-mentions", {}, {
    "./markdown-fences": await load("markdown-fences"),
    "./git-client": { pluginContext: async () => "" },
    "./agent-mentions": await load("agent-mentions", {}, {
      "./markdown-fences": await load("markdown-fences"),
    }),
    "./stores/agents": { useAgents: { getState: () => state }, sessionKey: () => "chat" },
    "./agent-slash": { slashEffects: () => ({ skills: [] }) },
    "./stores/skills": { skillsCatalog: () => [] },
  });
  const send = () => attachmentsForChatSend("@chat:agent:name", "one", []);
  const first = send();
  state.states.chat = { items: [{ kind: "message", text: "loaded" }] };
  finish();
  assert.equal((await first)[0].selection, "Assistant:\nloaded");
  const second = send();
  state.project = "two";
  state.states.chat.items[0].text = "another project";
  finish();
  assert.doesNotMatch((await second)[0].selection, /another project/);
});

test("indexed chat and file labels preserve local ranking across successive searches", async () => {
  const { indexMentionLabels, localScore } = await load("agent-mentions", {}, {
    "./paths": { fileName: value => value.split("/").at(-1) },
  });
  const rows = [["src/editor/EditorPane.tsx", "EditorPane.tsx"], ["Session notes", "chat1", "agent"], ["lib/styles.css"]];
  const score = indexMentionLabels(rows, row => row);
  for (const query of ["", "  ", "ed", "EP", ".tsx", "src/ed", "chat1", "sessoin", "none"]) {
    const scores = score(query);
    rows.forEach((row, i) => {
      const matches = row.map(label => localScore(label, query)).filter(value => value != null);
      assert.equal(scores[i], matches.length ? Math.max(...matches) : null);
    });
  }
});

test("mention queries exclude chats and discard stale index results", async () => {
  let cursor, timer, labels = 0;
  const slots = [];
  const react = {
    useMemo(fn, deps) {
      const i = cursor++;
      if (!slots[i] || deps.some((value, j) => value !== slots[i].deps[j])) slots[i] = { deps, value: fn() };
      return slots[i].value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      react.useMemo(() => { slots[i]?.(); slots[i] = fn(); }, deps);
    },
    useState(initial) {
      const i = cursor++;
      return [slots[i] ?? initial, value => { slots[i] = value; }];
    },
  };
  const sessions = Array.from({ length: 30 }, (_, i) => ({ name: "chat" + i }));
  const tabs = Object.fromEntries(sessions.map(({ name }) => [name, { kind: "agent", agent: "a", session: name }]));
  tabs.file = { kind: "file", path: "chat.ts" };
  const editor = { tabs, groups: [{ tabs: Object.keys(tabs) }], activeGroup: "one", recent: [] };
  const requests = [];
  const indexed = [];
  const searches = [];
  const { useMentionSearch } = await load("use-mention-search", {
    window: { setTimeout(fn) { timer = fn; }, clearTimeout() { timer = null; } },
  }, {
    react, "./agent-mentions": await load("agent-mentions", {}, { "./paths": { fileName: name => name } }),
    "./agent-summary": { chatLabel(item) { labels++; return item.name; } },
    "./paths": { fileName: path => path, projectKey: key => key },
    "./stores/agents": { useAgents: select => select({ sessions, active: { agent: "a" } }) },
    "./stores/editor": { activeTabOf: () => null, useEditor: Object.assign(select => select(editor), { getState: () => editor }) },
    "./stores/project-index": { useProjectIndex: select => select({ status: { project: "p", ready: true } }) },
    "./stores/projects": { useProjects: select => select({ groups: [] }) },
    "./project-watch": { acquireProjectWatch: () => ({ ready: Promise.resolve(), release() {} }) },
    "./workbench-client": {
      indexProject: async root => { indexed.push(root); return { ready: true }; },
      mentionSearch: (...args) => {
        searches.push(args);
        return new Promise(resolve => requests.push(resolve));
      },
    },
  });
  const render = (query, filter = null, visible = true) => {
    cursor = 0;
    return useMentionSearch("p", { query, filter }, visible);
  };
  assert.deepEqual(Array.from(render("").openMentions, item => item.path), ["chat.ts"]);
  timer();
  render("c");
  timer();
  requests[1](["new"]);
  await Promise.resolve();
  requests[0](["old"]);
  await Promise.resolve();
  assert.equal(render("c").hits[0], "new");
  assert.equal(render("ch").hits.length, 0);
  assert.deepEqual(Array.from(render("chat", "open").openMentions, item => item.path), ["chat.ts"]);
  assert.equal(labels, 0);
  assert.equal(timer, null);
  render("", null, false);
  assert.equal(timer, null);

  const chat = root => {
    cursor = 0;
    return useMentionSearch(root, { query: "notes", filter: null }, true, "chat");
  };
  assert.equal(chat("shared").openMentions.length, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(indexed, ["shared"]);
  chat("shared");
  timer();
  assert.deepEqual(Array.from(searches.at(-1).slice(0, 3)), ["shared", "notes", "files"]);
  requests.at(-1)([{ path: "one/notes.md", folder: false, indices: [4] }]);
  await Promise.resolve();
  const hit = chat("shared").hits[0];
  assert.equal(hit.path, "files/one/notes.md");
  assert.equal(hit.indices[0], 10);
  assert.equal(chat("other").hits.length, 0);
});

async function panelRows(react) {
  const source = await readFile(new URL("../../components/PanelRows.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: "PanelRows.tsx",
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const imports = {
    react, "react/jsx-runtime": await import("react/jsx-runtime"),
    "../lib/transcript-layout": await load("transcript-layout"),
    "../lib/observe-resize": { observeResize: react.observeResize },
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: key => imports[key] });
  return exports;
}

test("panel scroll position survives suspension and resets across projects", async () => {
  let ref;
  const { usePanelScroll } = await panelRows({
    useRef: value => ref ??= { current: value }, useCallback: fn => fn,
  });
  const target = new EventTarget();
  const detach = usePanelScroll("one")(target);
  target.scrollTop = 1234;
  target.dispatchEvent(new Event("scroll"));
  detach();
  target.scrollTop = 0;
  target.dispatchEvent(new Event("scroll"));
  const resume = usePanelScroll("one")(target);
  assert.equal(target.scrollTop, 1234);
  resume();
  const close = usePanelScroll("two")(target);
  assert.equal(target.scrollTop, 0);
  close();
});

test("history and compound task windows reserve the full scroll height", async () => {
  const react = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { PanelRows: Rows } = await panelRows(react);
  const render = (count, units) => renderToStaticMarkup(react.createElement(Rows, {
    items: Array.from({ length: count }, (_, i) => i), height: "22px", units,
    children: i => react.createElement("button", { key: i }, i),
  }));
  const history = render(10000);
  assert.equal(history.match(/<button>/g).length, 42);
  assert.match(history, /calc\(9958 \* 22px\)/);
  const tasks = render(10000, () => 2);
  assert.equal(tasks.match(/<button>/g).length, 26);
  assert.match(tasks, /calc\(19948 \* 22px\)/);
  assert.equal(render(80).match(/<button>/g).length, 80);
});

test("a distant rename or drag target stays mounted without expanding the intervening rows", async () => {
  const react = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { PanelRows } = await panelRows(react);
  const items = Array.from({ length: 10000 }, (_, i) => i);
  const render = pinned => renderToStaticMarkup(react.createElement(PanelRows, {
    items, pinned, height: "var(--projects-row-height)",
    children: i => react.createElement("button", { key: i }, i),
  }));
  const html = render(9000);
  assert.equal(html.match(/<button>/g).length, 43);
  assert.ok(html.includes("<button>9000</button>"));
  assert.ok(!html.includes("<button>8999</button>"));
  assert.ok(html.includes("calc(8958 * var(--projects-row-height))"));
  assert.ok(html.includes("calc(999 * var(--projects-row-height))"));
  assert.equal(render(7).match(/<button>/g).length, 42);
  assert.equal(render(10000).match(/<button>/g).length, 42);
});

test("panel scroll, resize and DOM find restore rows and release observers", async () => {
  let finding = false, view, effect, observed = 0, offset = 0;
  const listeners = new Map();
  const scroller = {
    scrollTop: 0, clientHeight: 220,
    getBoundingClientRect: () => ({ top: 0 }),
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name),
    querySelector: () => finding,
  };
  const section = { closest: () => scroller, getBoundingClientRect: () => ({ top: offset - scroller.scrollTop }) };
  const refs = [section, { getBoundingClientRect: () => ({ height: 22 }) }];
  let cursor = 0, findOpen = false;
  const { PanelRows: Rows } = await panelRows({
    useRef: () => ({ current: refs[cursor++ % 2] }),
    useMemo: fn => fn(),
    useLayoutEffect: fn => { effect = fn; },
    useState: initial => typeof initial === "boolean" ? [findOpen, flag => { findOpen = flag; }]
      : [view ?? initial, update => { view = update(view ?? initial); }],
    observeResize: (_, fn) => { observed++; listeners.set("resize", fn); return () => { observed--; listeners.delete("resize"); }; },
  });
  const element = Rows({ items: Array.from({ length: 1000 }, (_, i) => i), children: i => i, height: "22px" });
  const render = () => element.type(element.props).props.children[2];
  render();
  const dispose = effect();
  scroller.scrollTop = 11000;
  listeners.get("scroll")();
  assert.ok(render().includes(500));
  assert.ok(!render().includes(0));
  const pinned = element.type({ ...element.props, pinned: 0 }).props.children[2];
  assert.equal(pinned[0], 0);
  assert.equal(pinned[1].props.style.height, "calc(489 * 22px)");
  assert.ok(pinned.includes(500));
  finding = true;
  listeners.get("ce-ade-panel-find")();
  assert.equal(render().length, 1000);
  finding = false;
  listeners.get("ce-ade-panel-find")();
  offset = 12000;
  listeners.get("resize")();
  assert.equal(render().length, 0);
  dispose();
  assert.equal(observed, 0);
  assert.equal(listeners.size, 0);
});

test("compact React search results mount only the initial window of matching lines", async () => {
  const react = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const source = await readFile(new URL("../../components/Panels/SearchPanel/SearchPanel.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + "\nexport { SearchResults };", {
    fileName: "SearchPanel.tsx",
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const imports = {
    react, "react/jsx-runtime": await import("react/jsx-runtime"),
    "lucide-react": await import("lucide-react"),
    "../../../lib/search-window": await load("search-window"),
    "../../../lib/tree": { domId: (prefix, key) => prefix + "-" + key },
    "../../../lib/paths": { dirName: () => "", fileName: name => name },
    "../../../lib/cn": { cn: () => "" }, "../../Editor/FileIcon": { FileIcon: () => null },
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: key => imports[key] });
  const hits = Array.from({ length: 10000 }, (_, i) => ({ line: i + 1, column: 1, preview: "test", ranges: [[0, 4]] }));
  const file = { key: "file", path: "file", hits };
  const sections = [{ project: "", name: "", nodes: [{ kind: "file", file }] }];
  const render = collapsed => renderToStaticMarkup(react.createElement(exports.SearchResults, { sections, collapsed }));
  const html = render({});
  assert.equal(html.match(/aria-level="2"/g)?.length, 37);
  assert.ok(html.includes('title="file:37:1"'));
  assert.ok(!html.includes('title="file:38:1"'));
  assert.ok(!render({ file: true }).includes('aria-level="2"'));
});

test("search refresh keeps the visible match and fractional scroll offset", async () => {
  const { searchIndex, refreshedTop } = await load("search-window");
  const file = (key, lines) => ({ kind: "file", file: { key, hits: lines.map(line => ({ line, column: 1 })) } });
  const index = (...nodes) => searchIndex([{ name: "", nodes }], {});
  const before = index(file("a", [1, 2]), file("b", [3, 4, 5]));
  const after = index(file("b", [4, 5]));
  assert.equal(refreshedTop(before, after, 5 * 22 + 3, 22), 25);
  assert.equal(refreshedTop(before, after, 22, 22), 0);
});

test("compact search keeps a bounded range even within one large file", async () => {
  const { searchIndex, searchWindow } = await load("search-window");
  const file = { kind: "file", file: { key: "large", hits: new Array(100000) } };
  const folder = { kind: "folder", key: "src", children: [file] };
  const sections = [{ name: "project", nodes: [folder] }];
  const index = searchIndex(sections, {});
  assert.equal(index.count, 100003);
  assert.equal(index.blocks.length, 3);
  for (const row of [14, 22, 32.5]) {
    const view = searchWindow(index, row * 50000, row * 20, row);
    assert.equal(view.start, 49990);
    assert.equal(view.end, 50030);
    assert.equal(view.blocks.length, 1);
    assert.equal(view.blocks[0].node, file);
  }
  assert.equal(searchWindow(index, 5000, 440, 0).end, index.count);
  assert.equal(searchIndex(sections, { src: true }).count, 2);
  assert.equal(searchIndex(sections, { large: true }).count, 3);
});

test("compact search matches linear slicing across files and clamps stale scroll", async () => {
  const { searchIndex, searchWindow } = await load("search-window");
  const nodes = Array.from({ length: 1000 }, (_, i) =>
    ({ kind: "file", file: { key: String(i), hits: new Array(i % 7) } }));
  const index = searchIndex([{ name: "", nodes }], { 10: true });
  for (const top of [0, 5, 1000, 55555, 2000000]) {
    const view = searchWindow(index, top, 440, 22);
    assert.ok(view.end - view.start <= 41);
    assert.ok(view.end - view.start >= 20);
    assert.deepEqual(view.blocks, index.blocks.filter(b => b.start < view.end && b.end > view.start));
  }
});

test("stall reports correlate late samples and ignore unrelated slow frames", async () => {
  const { stallReport } = await load("performance/benchmarks");
  const frame = at => ({ kind: "frame", at, ms: 60 });
  const samples = [frame(100), frame(5100), frame(6200), frame(10300)];
  for (const at of [10320, 90, 5100]) samples.push({ kind: "agent.batch", at, ms: 25 });
  samples.push({ kind: "before", at: 80, ms: 20 }, { kind: "after", at: 160, ms: 5 });
  const report = stallReport(samples);
  assert.deepEqual({ ...report.recurring }, { frame: 3, "agent.batch": 3 });
  assert.deepEqual([...report.stalls[0].operations], ["agent.batch"]);
  assert.equal(report.stalls[2].operations.length, 0);
  assert.equal(stallReport(samples, 50, 5000, 10).recurring.frame, undefined);
  assert.equal(stallReport(Array.from({ length: 150 }, (_, i) => frame(i * 100))).stalls.length, 120);
  assert.throws(() => stallReport(samples, 0));
});

test("Monaco style updates cannot feed back into theme registration", async () => {
  let calls = 0, color = "", frame;
  const events = new Map();
  const theme = await load("monaco/theme", {
    document: { documentElement: { dataset: {} }, createElement: () => ({
      getContext: () => ({ clearRect() {}, fillRect() {}, getImageData: () => ({ data: [12, 34, 56] }) }),
    }) },
    getComputedStyle: () => ({ getPropertyValue: () => color }),
    window: {
      addEventListener: (key, fn) => events.set(key, fn),
      removeEventListener: key => events.delete(key),
    },
    requestAnimationFrame: fn => { frame = fn; return 1; },
    cancelAnimationFrame() {},
  }, {
    "./theme-metrics": { themeCounters: { requests: 0, applications: 0 } },
    "monaco-editor": { editor: { defineTheme() { calls++; }, setTheme() {} } },
  });
  theme.applyMonacoTheme();
  const dispose = theme.watchMonacoTheme();
  frame();
  for (let i = 0; i < 50; i++) {
    events.get("ce-ade-palette-change")();
    frame();
  }
  assert.equal(calls, 1);
  color = "#0c2238";
  events.get("ce-ade-palette-change")();
  frame();
  assert.equal(calls, 2);
  dispose();
  assert.equal(events.size, 0);
});

test("active turn indexing preserves finished rows and handles replacement and truncation", async () => {
  const { indexTranscript, groupTranscript, findTranscriptMatches, transcriptWindow } = await load("agent-transcript-rows");
  const history = Array.from({ length: 600 }, (_, i) => [
    { id: "q" + i, turnId: String(i), kind: "user", text: "question" },
    { id: "a" + i, turnId: String(i), kind: "message", text: "reply " + i },
    { id: "r" + i, turnId: String(i), kind: "result", result: {}, prompt: "" },
  ]).flat();
  let first = indexTranscript(history);
  let live = [...history, { kind: "user", turnId: "live", id: "live", text: "hello" }];
  for (const items of [live, [...live, { kind: "message", id: "m", turnId: "live", text: "stream" }],
    history.slice(3), history.slice(0, 30), []]) {
    const next = indexTranscript(items, first);
    assert.deepEqual(next.rows, groupTranscript(items));
    if (items === live) assert.equal(first.rows[0], next.rows[0]);
    first = next;
  }
  const rows = groupTranscript(history);
  const matches = findTranscriptMatches(history, rows, "reply 599", false);
  assert.equal(matches[0], rows.length - 1);
  const range = transcriptWindow(rows.map(() => 100), matches[0] * 100, 600);
  assert.ok(range.start <= matches[0] && range.end > matches[0]);
  assert.ok(range.end - range.start < 20);
});

test("overdue idle work shares one timer and yields between callbacks", async () => {
  let now = 1000, tick;
  let count = 0;
  const events = {};
  const gate = await load("input-gate", {
    performance: { now: () => now },
    window: {
      addEventListener: (key, fn) => { events[key] = fn; },
      setInterval: fn => { assert.equal(tick, undefined); tick = fn; return 1; },
      clearInterval: () => { tick = undefined; },
    },
  });
  gate.installInputGate();
  for (let i = 0; i < 3; i++) gate.runWhenIdle(() => { count++; now += 3; });
  now += 1200;
  events.input();
  tick();
  assert.equal(count, 1);
  now += 200;
  tick();
  assert.equal(count, 2);
  tick();
  assert.equal(count, 3);
  assert.equal(tick, undefined);
});

test("reconciliation does not overlap and removes all wakeups on disposal", async () => {
  let now = 0, wake, finish, visibility;
  const idle = new Set();
  const document = {
    hidden: false,
    addEventListener: (_, fn) => { visibility = fn; },
    removeEventListener: () => { visibility = undefined; },
  };
  const jobs = await load("runtime/background-jobs", {
    performance: { now: () => now }, document,
    window: {
      addEventListener() {}, removeEventListener() {},
      setTimeout: fn => { wake = fn; return 1; },
      clearTimeout: () => { wake = undefined; },
    },
  }, {
    "../performance/profiler": { profiling: false },
    "../input-gate": { runWhenIdle(fn) { idle.add(fn); return () => idle.delete(fn); } },
  });
  const stop = jobs.reconcile(() => new Promise(resolve => { finish = resolve; }), 100);
  now = 150;
  wake();
  assert.equal(wake, undefined);
  assert.equal(idle.size, 1);
  for (const task of idle) task();
  idle.clear();
  await Promise.resolve();
  now = 500;
  visibility({ type: "visibilitychange" });
  assert.equal(wake, undefined);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof wake, "function");
  now = 800;
  wake();
  stop();
  assert.equal(idle.size, 0);
  assert.equal(wake, undefined);
  assert.equal(visibility, undefined);
});

test("resume coalesces focus and visibility and starts only one check per idle turn", async () => {
  let wake, idle, now = 0;
  const events = {};
  const listeners = {
    addEventListener(key, fn) { events[key] = fn; },
    removeEventListener(key) { delete events[key]; },
  };
  const document = { ...listeners, hidden: false };
  const jobs = await load("runtime/background-jobs", {
    performance: { now: () => now }, document,
    window: {
      ...listeners,
      setTimeout(fn) { wake = fn; return 1; },
      clearTimeout() { wake = undefined; },
    },
  }, {
    "../performance/profiler": { profiling: false },
    "../input-gate": { runWhenIdle(fn) {
      assert.equal(idle, undefined);
      idle = fn;
      return () => { idle = undefined; };
    } },
  });
  const calls = [];
  const stopA = jobs.reconcile(() => calls.push("A"), 100, "focus");
  const stopB = jobs.reconcile(() => calls.push("B"), 100, "visible");
  const stopC = jobs.reconcile(() => calls.push("C"), 100);
  const emit = type => events[type]({ type });
  const dispatch = () => {
    const fn = idle;
    idle = undefined;
    fn();
  };
  emit("focus");
  wake();
  document.hidden = true;
  emit("visibilitychange");
  assert.equal(idle, undefined);
  assert.equal(wake, undefined);
  now = 500;
  document.hidden = false;
  emit("visibilitychange");
  emit("focus");
  wake();
  emit("focus");
  dispatch();
  assert.deepEqual(calls, ["A"]);
  await Promise.resolve();
  wake();
  stopB();
  dispatch();
  assert.deepEqual(calls, ["A", "C"]);
  stopA();
  stopC();
  await Promise.resolve();
  assert.deepEqual(events, {});
  assert.equal(wake, undefined);
});

test("IPC profiling preserves native results and errors and records only command names", async () => {
  const samples = [];
  const error = new Error("private error");
  const payload = { path: "private path" };
  const invoke = async (command, args) => {
    assert.equal(args, payload);
    if (command === "fail") throw error;
    return args;
  };
  const deps = {
    "@tauri-apps/api/core": { invoke },
    "./profiler": { profiling: false, sample: (...args) => samples.push(args) },
  };
  assert.equal((await load("performance/ipc", {}, deps)).invoke, invoke);
  deps["./profiler"].profiling = true;
  const ipc = await load("performance/ipc", { performance: { now: () => 42 } }, deps);
  assert.equal(await ipc.invoke("read", payload), payload);
  await assert.rejects(ipc.invoke("fail", payload), caught => caught === error);
  assert.deepEqual(samples, [["ipc.read", 42], ["ipc.fail", 42]]);
});

test("view counts release once and disappear after the last unmount", async () => {
  const { acquire, resourceSnapshot } = await load("performance/resource-tracker", {}, {
    react: {}, "./profiler": { profiling: true },
  });
  const first = acquire("agent.mounted");
  const second = acquire("agent.mounted");
  assert.equal(resourceSnapshot()["agent.mounted"], 2);
  first();
  first();
  assert.equal(resourceSnapshot()["agent.mounted"], 1);
  second();
  assert.equal(Object.keys(resourceSnapshot()).length, 0);
});

test("profile summaries account for display rate and bound retained samples", async () => {
  const benchmarks = await load("performance/benchmarks");
  const { sample, profileSnapshot } = await load("performance/profiler", {
    window: {}, localStorage: { getItem: () => "1" },
  }, { "./benchmarks": benchmarks });
  for (let i = 0; i < 17000; i++) sample("frame", i, 1000 / 60);
  const snapshot = profileSnapshot();
  assert.equal(snapshot.length, 16384);
  assert.equal(snapshot[0].at, 616);
  assert.equal(benchmarks.summarize(snapshot, 60).spanMs, 16999 + 1000 / 60 - 616);
  assert.equal(benchmarks.summarize(snapshot, 60).missedFrames, 0);
  assert.equal(benchmarks.summarize(snapshot, 120).missedFrames, 16384);
  const events = Array.from({length: 100}, (_, i) => ({ kind: "input.afterFrame", at: i, ms: 100 - i }));
  const result = benchmarks.summarize([...events, { kind: "longtask.self", at: 100, ms: 51 }], 144);
  assert.equal(result.longTasks, 1);
  assert.equal(result.timings["input.afterFrame"].p50, 50);
  assert.equal(result.timings["input.afterFrame"].p95, 95);
  assert.equal(result.timings["input.afterFrame"].p99, 99);
  assert.throws(() => benchmarks.summarize(events, 0));
});

test("profile reset rejects old callbacks and reports truncated traces", async () => {
  const window = { addEventListener() {} };
  const { installProfiler, sample } = await load("performance/profiler", {
    window, localStorage: { getItem: () => "1" }, performance: { now: () => 100 },
    document: { addEventListener() {} }, requestAnimationFrame() {},
    PerformanceObserver: { supportedEntryTypes: [] },
  }, { "./benchmarks": await load("performance/benchmarks") });
  installProfiler(() => ({}));
  window.ceAdeReset(3);
  sample("late", 99, 10);
  for (let i = 0; i < 4; i++) sample("frame", 100 + i, 1);
  assert.equal(window.ceAdeSummary(144).overwritten, 1);
  assert.equal(window.ceAdeSummary(144).spanMs, 3);
  assert.throws(() => window.ceAdeReset(262145));
  window.ceAdeReset();
  assert.equal(window.ceAdeSummary(144).overwritten, 0);
  assert.equal(window.ceAdeProfile().length, 0);
});

test("task panel offers distinct restart, cancel and stop actions for parents and dependencies", async () => {
  const source = await readFile(new URL("../../components/Panels/TasksPanel/TasksPanel.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + "\nexport { TaskControls, runFailure };", {
    fileName: "TasksPanel.tsx",
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const render = (type, props) => ({ type, props });
  vm.runInNewContext(outputText, { exports, require: () => ({ jsx: render, jsxs: render }) });
  for (const child of [true, false]) {
    const actions = [];
    const controls = state => exports.TaskControls({
      name: "Run", slug: "run", child, onAction: (_, action) => actions.push(action),
      run: state && { state, running: state !== "failed" },
    }).props.children.filter(c => c.type === "button").map(c => c.props);
    const click = button => button.onClick({ stopPropagation() {} });
    click(controls()[0]);
    const [restart, stop] = controls("partial");
    click(restart);
    click(stop);
    assert.deepEqual(actions, ["run", "restart", "stop"]);
    assert.equal(controls("restarting")[0].disabled, true);
    assert.equal(controls("restarting")[1]["aria-label"], "Cancel restart Run");
    assert.equal(controls("stopping")[1].disabled, true);
    assert.equal(controls("failed").length, 1);
    assert.equal(exports.runFailure({ exitCode: 1 }), "1");
  }
});

test("task panel keeps a colored section when members use individual status buttons", async () => {
  const source = await readFile(new URL("../../components/Panels/TasksPanel/TasksPanel.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: "TasksPanel.tsx",
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const member = {
    group: "web ui", showInPanel: true,
    groupOptions: { name: "Web UI", color: "#08cab4", groupInTaskbar: false },
  };
  const tasks = [{ ...member, name: "Check" }, { ...member, name: "Test", statusBar: false }];
  const loaded = { repo: { tasks, adeDir: true, tasksFile: true, tasksWarnings: [] } };
  const nodes = new Map();
  const render = (type, props) => {
    if (props.id) nodes.set(props.id, props);
    return { type, props };
  };
  const imports = {
    jsx: render, jsxs: render, useMemo: fn => fn(), useEffect() {}, usePanelScroll() {}, cn: () => "",
    useState: init => [typeof init === "function" ? init() : init, () => {}],
    projectKey: p => p, useTasks: select => select({ loaded }),
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: () => imports });
  exports.TasksPanel({ project: "repo" });
  assert.equal(nodes.get("tasks-section-title-web-ui").children, "Web UI");
  assert.equal(nodes.get("tasks-section-color-web-ui").style.backgroundColor, "#08cab4");
  assert.equal(nodes.get("tasks-section-count-web-ui").children, 2);
});

test("taskbar keeps partial failures visible and disables restart while busy", async () => {
  const source = await readFile(new URL("../../components/StatusBar/TaskStatusItems.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: "TaskStatusItems.tsx",
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const calls = [];
  const run = { running: true, state: "partial", error: "Backend failed" };
  const state = {
    loaded: { repo: { tasks: [{ name: "Run", statusBar: true }, { name: "Backend", statusBar: false }] } },
    runs: { Run: run },
    run: async (...args) => calls.push(["run", ...args]),
    stop: async (...args) => calls.push(["stop", ...args]),
  };
  const exports = {};
  const render = (type, props) => ({ type, props });
  const imports = {
    jsx: render, jsxs: render, useMemo: fn => fn(), cn: (...args) => args.join(" "),
    useRef: current => ({ current }), useLayoutEffect() {}, useState: value => [value, () => {}],
    useId: () => "test", useEffect() {}, useSettings: select => select({ statusBarTasksView: "all" }),
    projectKey: p => p, useActiveProject: () => ({ path: "repo" }),
    taskRunKey: (_, name) => name, useTasks: Object.assign(fn => fn(state), { getState: () => state }),
  };
  vm.runInNewContext(outputText, { exports, require: () => imports });
  const items = () => exports.TaskStatusItems().props.children[1].props.children.props.children;
  const button = () => items()[0].props;
  assert.equal(items().length, 1);
  const restart = button();
  assert.match(restart.title, /Backend failed/);
  assert.equal(restart["aria-label"], "Restart Run");
  restart.onClick();
  assert.deepEqual(calls, [["run", "repo", "Run"]]);
  run.state = "restarting";
  assert.equal(button().disabled, true);
  assert.equal(button()["aria-label"], "Run is restarting");

  const options = { name: "Web UI", color: "#08cab4", groupInTaskbar: true };
  const member = { group: "web ui", groupOptions: options, statusBar: true, command: "pnpm test" };
  state.loaded.repo.tasks = [
    { ...member, name: "Check" },
    { ...member, name: "Hidden", statusBar: false },
    { ...member, name: "Test" },
  ];
  const grouped = items();
  assert.equal(grouped.length, 1);
  const menu = grouped[0].type(grouped[0].props);
  const [trigger, popup] = menu.props.children;
  assert.equal(trigger.props.title, "Web UI");
  assert.equal(trigger.props.style.color, "#08cab4");
  assert.deepEqual(Array.from(popup.props.children, item => item.props["aria-label"]), ["Run Check", "Run Test"]);
  options.groupInTaskbar = false;
  assert.deepEqual(Array.from(items(), item => item.props.id), ["status-task-check", "status-task-test"]);
});

test("task snapshots recover the current terminal and reject older compound runs", async () => {
  let snapshot = [{ name: "Run", runId: 3, running: true, state: "ready" },
    { name: "Backend", runId: 5, running: true, state: "ready" }];
  const terminals = [{ project: "repo", task: "Backend", taskRunId: 5, key: "backend-tab" }];
  const { useTasks, taskRunKey } = await load("stores/tasks", {}, {
    zustand: await import("zustand/vanilla").then(({ createStore }) => ({ create: createStore })),
    "../runtime/task-config": { coalesceRefresh: () => (_, run) => run() },
    "../paths": { projectKey: p => p },
    "../workbench-client": { projectAde: async () => ({ runs: snapshot }) },
    "./terminals": { useTerminals: { subscribe() {}, getState: () => ({ terminals }) } },
  });
  const group = taskRunKey("repo", "Run");
  const backend = taskRunKey("repo", "Backend");
  await useTasks.getState().load("repo");
  assert.equal(useTasks.getState().runs[backend].terminalKey, "backend-tab");
  useTasks.getState().applyStatus({ project: "repo", name: "Run", runId: 6, state: "partial", running: true });
  await useTasks.getState().load("repo");
  assert.equal(useTasks.getState().runs[group].state, "partial");
  snapshot = [{ name: "Backend", runId: 7, running: true, state: "starting" }];
  await useTasks.getState().load("repo");
  assert.equal(useTasks.getState().runs[backend].terminalKey, null);
  assert.equal(useTasks.getState().runs[group], undefined);
});

test("task restart preserves split panes and resets only the replaced session", async () => {
  let seq = 0;
  const { useTerminals } = await load("stores/terminals", {}, {
    zustand: await import("zustand/vanilla").then(({ createStore }) => ({ create: createStore })),
    "../paths": { projectKey: p => p, projectOwner: p => p, newId: () => String(++seq), fileName: p => p },
  });
  const launch = (task, taskRunId) => useTerminals.getState().add("repo", task, { task, taskRunId, group: "compound:Run" });
  const backend = launch("backend", 1);
  launch("frontend", 2);
  const [a,b] = useTerminals.getState().terminals;
  assert.equal(a.group, b.group);
  useTerminals.getState().resizePanes(a.group, [.3,.7]);
  useTerminals.getState().exited(backend, 1);
  assert.equal(launch("backend", 3), backend);
  const state = useTerminals.getState();
  assert.equal(state.terminals.length, 2);
  assert.equal(state.terminals[1], b);
  assert.notEqual(state.terminals[0].sessionKey, a.sessionKey);
  assert.equal(state.terminals[0].exited, false);
  assert.deepEqual(state.paneSizes[a.group], [.3,.7]);
  const other = state.add("other", "backend", { task: "backend", taskRunId: 4, group: "compound:Run" });
  const otherTab = useTerminals.getState().terminals.find(t => t.key === other);
  assert.notEqual(otherTab.group, a.group);
  const replace = (task, taskRunId) => useTerminals.getState().add("repo", task, {
    task, taskRunId, group: "compound:Run", background: true,
  });
  state.activate("repo", b.key);
  for (let i = 0; i < 10; i++) {
    const id = 5 + i * 2;
    assert.equal(replace("backend", id), a.key);
    assert.equal(replace("frontend", id + 1), b.key);
    const current = useTerminals.getState();
    assert.equal(current.terminals.length, 3);
    assert.equal(current.terminals[2], otherTab);
    assert.equal(current.active.repo, b.key);
    assert.deepEqual(current.paneSizes[a.group], [.3,.7]);
    replace("backend", id - 1);
    assert.equal(useTerminals.getState().terminals[0], current.terminals[0]);
  }
  const frontend = useTerminals.getState().terminals[1];
  state.remove(a.key);
  assert.notEqual(replace("backend", 25), a.key);
  assert.equal(useTerminals.getState().terminals[0], frontend);
  assert.equal(useTerminals.getState().terminals[1].group, frontend.group);
});

test("only manual Show opens Terminal; task starts, attachments and failures respect the panel", async () => {
  let seq = 0, workingInPanel = false;
  const events = {};
  const zustand = { create: (await import("zustand/vanilla")).createStore };
  const paths = { projectKey: p => p, projectOwner: p => p, newId: () => String(++seq), fileName: p => p };
  const { useTerminals } = await load("stores/terminals", {}, { zustand, "../paths": paths });
  const layout = {
    left: { open: false }, right: { open: false }, bottomOpen: false, bottomTab: "terminal",
    showTool(tool) { this.bottomOpen = true; this.bottomCollapsed = false; this.bottomTab = tool; },
  };
  const document = { getElementById: () => ({ contains: () => workingInPanel }) };
  const replies = [];
  const { useTasks, startTaskPump } = await load("stores/tasks", { document }, {
    "@tauri-apps/api/window": { getCurrentWindow: () => ({ label: "main" }) },
    "../task-dismiss": await load("task-dismiss"),
    zustand, "../paths": paths,
    "../runtime/task-config": { coalesceRefresh: () => (_, run) => run() },
    "./terminals": { useTerminals },
    "./layout": { useLayout: { getState: () => layout }, toolIsShowing: (side, tool) => side.open && side.active === tool },
    "@tauri-apps/api/event": { emit: (name, ok) => replies.push([name, ok]), listen: async (name, fn) => {
      events[name] = fn;
      return () => { delete events[name]; };
    } },
  });
  const stop = startTaskPump();
  const state = useTerminals.getState;
  const launch = (name, runId, origin, focus = true) => events["task-terminal-request"]({
    payload: { project: "repo", task: { name, presentation: { focus } }, runId, origin },
  });
  const shell = state().add("repo");
  launch("check", 1, "agent");
  const check = state().terminals.find(tab => tab.task === "check").key;
  assert.equal(layout.bottomOpen, false);
  launch("manual", 2, "user");
  assert.equal(layout.bottomOpen, false);
  // Approved temporary commands arrive as agent requests with focus forced on.
  launch("approved", 3, "agent");
  assert.equal(layout.bottomOpen, false);
  for (const origin of ["agent", "user"]) {
    events["task-reveal"]({ payload: ["repo", "check", origin] });
    assert.equal(layout.bottomOpen, false);
  }
  useTasks.setState({ loaded: { repo: { tasks: [{ name: "manual", presentation: { reveal: "silent" } }] } } });
  events["task-status"]({ payload: { project: "repo", name: "manual", runId: 2, running: false, state: "failed", exitCode: 1 } });
  state().exited(state().terminals.find(tab => tab.task === "manual").key, 1);
  assert.equal(layout.bottomOpen, false);
  assert.equal(state().active.repo, shell);
  layout.bottomOpen = true;
  layout.bottomCollapsed = true;
  events["task-reveal"]({ payload: ["repo", "check", "user"] });
  assert.equal(layout.bottomCollapsed, true);
  layout.bottomCollapsed = false;
  layout.bottomTab = "tasks";
  events["task-reveal"]({ payload: ["repo", "check", "agent"] });
  assert.equal(layout.bottomTab, "tasks");

  layout.bottomOpen = false;
  useTasks.getState().show("repo", "check");
  assert.equal(layout.bottomOpen, true);
  assert.equal(layout.bottomTab, "terminal");
  assert.equal(state().active.repo, check);
  assert.ok(state().focusNonce > 0);
  launch("check", 4, "agent", false);
  assert.equal(state().active.repo, check);
  assert.equal(state().focusNonce, 0);

  state().activate("repo", shell);
  const before = state().focusNonce;
  workingInPanel = true;
  launch("build", 5, "agent");
  assert.equal(state().terminals.length, 5);
  assert.equal(state().active.repo, shell);
  assert.equal(state().focusNonce, before);

  workingInPanel = false;
  events["task-reveal"]({ payload: ["repo", "check", "agent"] });
  assert.equal(state().active.repo, check);
  assert.equal(state().focusNonce, 0);
  launch("manual", 6, "user");
  assert.ok(state().focusNonce > 0);
  const manual = state().active.repo;
  const other = state().add("other");
  const dismiss = runId => events["task-dismiss"]({ payload: {
    name: "check", project: "repo", runId, terminalId: null, reply: "ack",
  } });
  dismiss(1);
  assert.ok(state().terminals.some(tab => tab.taskRunId === 4));
  dismiss(4);
  assert.ok(!state().terminals.some(tab => tab.taskRunId === 4));
  assert.deepEqual(replies, [["ack", true], ["ack", true]]);
  assert.equal(state().active.repo, manual);
  assert.equal(state().active.other, other);
  stop();
});

test("task pump rejects stale terminal requests and exits without a mounted renderer", async () => {
  let terminalChange;
  const events = {}, terminals = [], pending = [], restarts = [];
  const { useTasks, startTaskPump, taskRunKey } = await load("stores/tasks", {}, {
    "@tauri-apps/api/window": { getCurrentWindow: () => ({ label: "main" }) },
    zustand: await import("zustand/vanilla").then(({ createStore }) => ({ create: createStore })),
    "../runtime/task-config": { coalesceRefresh: () => (_, run) => run() },
    "../paths": { projectKey: p => p },
    "../workbench-client": { runTask: async (...args) => restarts.push(args), taskLog: () => new Promise(resolve => pending.push(resolve)) },
    "./toasts": { dismissToast() {} },
    "./terminals": { useTerminals: { subscribe(fn) { terminalChange = fn; }, getState: () => ({
      active: {}, terminals, add(project, cwd, options) {
        terminals.push({ ...options, project });
        return "terminal-" + options.taskRunId;
      },
    }) } },
    "@tauri-apps/api/event": { listen: async (name, fn) => {
      events[name] = fn;
      return () => { delete events[name]; };
    } },
  });
  const stop = startTaskPump();
  const key = taskRunKey("project", "check");
  const status = (runId, running) => events["task-status"]({ payload: {
    project: "project", name: "check", runId, running, exitCode: running ? null : 0, error: null,
  } });
  const open = runId => events["task-terminal-request"]({ payload: {
    project: "project", task: { name: "check", presentation: {} }, runId,
  } });
  status(2, true);
  open(2);
  events["task-status"]({payload: { project: "project", name: "claimed", runId: 8, terminalId: 19, running: true, state: "running" }});
  events["task-terminal-request"]({payload: { project: "project", task: { name: "claimed", presentation: {} }, runId: 8 }});
  assert.equal(terminals.length, 1);
  const stale = useTasks.getState().select("project", "check");
  status(3, true);
  open(3);
  open(1);
  status(2, false);
  const current = useTasks.getState().runs[key];
  assert.equal(current.terminalKey, "terminal-3");
  assert.equal(current.running, true);
  assert.equal(terminals.length, 2);
  const terminal = { key: current.terminalKey, task: "check", longRunning: true, readyPattern: "", id: 0 };
  assert.equal(current.ready, false);
  terminalChange({ terminals: [{ ...terminal, id: 44 }] }, { terminals: [terminal] });
  assert.equal(useTasks.getState().runs[key].ready, false);
  events["task-status"]({payload: {project: "project", name: "check", runId: 3, state: "ready", running: true, ready: true}});
  assert.equal(useTasks.getState().runs[key].ready, true);
  await Promise.all([useTasks.getState().run("project", "check"), useTasks.getState().rerun("project", "check")]);
  assert.deepEqual(restarts, [["project", "check", 3]]);
  status(3, false);
  assert.equal(useTasks.getState().runs[key].ready, false);
  status(3, true);
  assert.equal(useTasks.getState().runs[key].exitCode, 0);
  const latest = useTasks.getState().select("project", "check");
  pending[1](["done"]);
  await latest;
  pending[0](["old", "longer"]);
  await stale;
  assert.deepEqual(useTasks.getState().logs[key], ["done"]);
  stop();
  await Promise.resolve();
  assert.deepEqual(Object.keys(events), []);
});

test("one resize observer batches targets, respects disposal and releases the last frame", async () => {
  let notify, frame, disconnected = 0, created = 0;
  const targets = new Set();
  const { observeResize } = await load("observe-resize", {
    ResizeObserver: class {
      constructor(fn) { notify = fn; created++; }
      observe(el) { targets.add(el); }
      unobserve(el) { targets.delete(el); }
      disconnect() { disconnected++; }
    },
    requestAnimationFrame(fn) { assert.equal(frame, undefined); frame = fn; return 1; },
    cancelAnimationFrame() { frame = undefined; },
  });
  const a = {}, b = {}, calls = [];
  const stopA = observeResize(a, () => calls.push("a"));
  const stopB = observeResize(b, () => calls.push("b"));
  const stopOther = observeResize(a, () => calls.push("other"));
  notify([{target:a}, {target:b}]);
  notify([{target:b}]);
  stopOther();
  assert.equal(targets.size, 2);
  const run = frame;
  frame = undefined;
  run();
  assert.deepEqual(calls, ["a", "b"]);
  notify([{target:a}]);
  stopA();
  stopA();
  stopB();
  assert.equal(frame, undefined);
  assert.equal(created, 1);
  assert.equal(targets.size, 0);
  assert.equal(disconnected, 1);
});

test("browser layout serializes native calls, skips duplicates and closes only after release", async () => {
  const calls = [];
  let finish;
  const client = await load("browser-client", {queueMicrotask}, {
    "./browser-devtools": { forgetDock() {} },
    "./git-client": {browserSurfaceLayout: async (_, layout) => {
      calls.push(["browser_surface_layout", layout.visible]);
      if (layout.visible) await new Promise(resolve => { finish = resolve; });
    }},
    "./performance/ipc": {invoke: async (op, args) => {
      calls.push([op, args.visible]);
    }},
  });
  const bounds = { x: 0, y: 0, width: 400, height: 200 };
  client.retainBrowser("a");
  await client.browserOpen("a", "https://example.org", bounds);
  await client.browserLayout("a", bounds, true);
  const first = client.browserLayout("a", {...bounds, x:1}, true);
  await Promise.resolve();
  client.browserLayout("a", {...bounds, x:2}, true);
  client.browserLayout("a", bounds, false);
  assert.equal(calls.length, 2);
  finish();
  await first;
  client.releaseBrowser("a");
  client.retainBrowser("a");
  await client.browserOpen("a", "https://example.org", bounds);
  assert.deepEqual(calls, [["browser_open", undefined], ["browser_surface_layout", true], ["browser_surface_layout", false]]);
  client.releaseBrowser("a");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.at(-1)[0], "browser_close");
});

test("split task panels share one fallback and ignore changes after final disposal", async () => {
  let check, stopped = 0, loads = 0, reads = 0, time = 1;
  const {watchTaskConfig, taskConfigChanged} = await load("runtime/task-config", {
    document: {hidden:false},
  }, {
    "../paths": { projectKey: key => key.toLowerCase() },
    "../workbench-client": {statPath: async () => { reads++; return {exists:true,mtimeMs:time}; }},
    "./background-jobs": {reconcile: fn => { assert.equal(check, undefined); check = fn; return () => stopped++; }},
  });
  assert.ok(taskConfigChanged([".ce-ade\\tasks.yml"]));
  assert.ok(taskConfigChanged([".CE-ADE/mcp.json"]));
  assert.equal(taskConfigChanged(["src/tasks.yml"]), false);
  const reload = async () => {loads++;};
  const stopA = watchTaskConfig("Project",reload,() => assert.fail());
  const stopB = watchTaskConfig("project",reload,() => assert.fail());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads,4);
  await check();
  assert.equal(loads,1);
  stopA();
  time++;
  await check();
  assert.equal(loads,2);
  time++;
  const inFlight = check();
  stopB();
  await inFlight;
  assert.equal(stopped,1);
  assert.equal(loads,2);
});

test("diff pool cancels stale jobs, recovers from worker errors and expires idle workers", async () => {
  const workers = [], timers = new Set(), results = [];
  class FakeWorker {
    constructor() { workers.push(this); }
    postMessage(request) { this.request = request; }
    terminate() { this.stopped = true; }
  }
  const {requestDiff} = await load("diff-jobs", {
    window: {
      setTimeout(fn) { timers.add(fn); return fn; },
      clearTimeout(fn) { timers.delete(fn); },
    },
  }, {
    "../workers/diff.worker?worker": {__esModule:true, default:FakeWorker},
    "./performance/profiler": {profiling:false},
  });
  const submit = x => requestDiff("card", x, "", result => results.push(result), () => results.push("failure"));
  const cancel = submit("obsolete");
  submit("active");
  const queued = submit("unmounted");
  submit("next");
  assert.equal(workers.length,2);
  queued();
  const late = workers[0].onmessage;
  cancel();
  late({data:"stale"});
  assert.equal(workers[0].stopped,true);
  assert.equal(workers[2].request.left,"next");
  workers[1].onerror();
  workers[2].onmessage({data:"correct"});
  assert.deepEqual(results,["failure","correct"]);
  for (const fn of timers) fn();
  assert.ok(workers.every(worker => worker.stopped));
});

test("project refreshes collapse concurrent requests and retain one trailing change", async () => {
  const { coalesceRefresh } = await load("runtime/task-config");
  const refresh = coalesceRefresh();
  let reads = 0, release;
  const read = async () => {
    reads++;
    if (reads === 1) await new Promise(resolve => { release = resolve; });
  };
  const first = refresh("a",read);
  assert.equal(refresh("a",read),first);
  await Promise.resolve();
  for (let i=0;i<100;i++) assert.equal(refresh("a",read),first);
  await refresh("b",async () => {});
  assert.equal(reads,1);
  release();
  await first;
  assert.equal(reads,2);
  await assert.rejects(refresh("a",async () => { throw new Error("failed"); }));
  await refresh("a",read);
  assert.equal(reads,3);
});

test("search batches preserve untouched files, count matches and discard stale work", async () => {
  let frame;
  const {searchResults} = await load("search-results", {
    requestAnimationFrame(fn) { assert.equal(frame, undefined); frame = fn; return 1; },
    cancelAnimationFrame() { frame = undefined; },
  });
  const snapshots = [];
  const stream = searchResults(files => snapshots.push(files));
  const hit = {path:"a", ranges:[[0,1],[3,4]]};
  stream.append([hit, {...hit,path:"b"}],"project");
  stream.append([hit],"project");
  frame();
  assert.equal(snapshots[0][0].matches,4);
  stream.append([{...hit,ranges:[]}],"project");
  stream.flush();
  assert.equal(snapshots[1][0].matches,5);
  assert.equal(snapshots[0][0].hits.length,2);
  assert.equal(snapshots[1][1],snapshots[0][1]);
  stream.append([hit],"project");
  stream.reset();
  assert.equal(frame,undefined);
  stream.append([{...hit,project:"A"},{...hit,project:"B"}],null);
  frame();
  assert.equal(snapshots[2].length,2);
  assert.equal(snapshots[2][0].matches,2);
  stream.reset(snapshots[2]);
  stream.append([{...hit,project:"B"},{...hit,project:"A"}],null);
  assert.equal(frame, undefined);
  stream.flush();
  assert.equal(snapshots[3][0].project, "A");
  stream.reset(snapshots[3]);
  stream.flush();
  assert.equal(snapshots[4].length, 0);
});

test("completed Markdown cache reuses GFM parsing within its source and entry limits", async () => {
  const {remarkCompleted} = await load("agent/markdown-cache");
  const parser = { parser: source => ({source}) };
  remarkCompleted.call(parser);
  const first = parser.parser("first");
  assert.equal(parser.parser("first"), first);
  for (let i=0;i<128;i++) parser.parser(String(i));
  assert.notEqual(parser.parser("first"), first);
  const big = "x".repeat(65537);
  assert.notEqual(parser.parser(big), parser.parser(big));
  const second = parser.parser("second");
  for (let i=0;i<5;i++) parser.parser(String(i).repeat(60000));
  assert.notEqual(parser.parser("second"),second);
});

test("LSP sends the negotiated payload, orders edits before requests, and releases timers", async () => {
  for (const sync of [2, {change:1,save:{includeText:true}}, {change:2,openClose:false}]) {
    const events = [], timers = new Set();
    let edit, reads = 0, disposed = 0, version = 1;
    const record = kind => async (...args) => { events.push([kind,...args]); };
    const listen = async () => () => {};
    const {LspClient} = await load("lsp/client", {
      window: { setTimeout(fn) {timers.add(fn);return fn;}, clearTimeout(fn) {timers.delete(fn);} },
    }, {
      "../workbench-client": {
        onLspDiagnostics:listen,onLspProgress:listen,onLspApplyEdit:listen,
        lspDocumentOpen:record("open"),lspDocumentChange:record("change"),
        lspDocumentSave:record("save"),lspRequest:record("request"),
      },
      "./convert":{toLspRange:range=>range,lspLanguageId:()=>"ts"},
    });
    const model = {
      uri:"file",getVersionId:()=>version,getValue(){reads++;return "text"+version;},
      onDidChangeContent(fn){edit=fn;return {dispose(){disposed++;}};},
    };
    const client = new LspClient("key","project",{label:"test"},{id:1},{log:assert.fail});
    client.capabilities = {textDocumentSync:sync};
    client.open(model);
    for (const text of ["a","b"]) {
      version++;
      edit({changes:[{text,range:{},rangeLength:0}]});
    }
    await client.request("hover",{}, {onCancellationRequested:()=>({dispose(){disposed++;}})});
    assert.equal(events[0].at(-1),"text1");
    assert.equal(events.at(-1)[0],"request");
    if (sync === 2) {
      assert.equal(events[1][4],"");
      assert.equal(events[1][5].map(c=>c.text).join(""),"ab");
      assert.equal(reads,1);
    } else if (sync.change === 1) {
      assert.equal(events[1][4],"text3");
      assert.equal(events[1][5].length,0);
    } else assert.equal(events.length,2);
    client.saved(model);
    await assert.rejects(client.request("hover",{}, {isCancellationRequested:true}), error=>error.quiet);
    assert.equal(events.at(-1).at(-1), sync.change === 1 ? "text3" : "");
    edit({changes:[{text:"c"}]});
    client.lost();
    assert.equal(timers.size,0);
    assert.equal(disposed,2);
  }
});

test("YAML discovery blocks automatic post-turn checks even with saved selections", async () => {
  const policy = await load("agent/validation-policy");
  const workspace = {
    discover: async () => ({taskConfigFile: ".ce-ade/tasks.yaml", hooks: {configured: true}}),
    getPrefs: () => ({autoValidate: true, selectedCheckIds: ["lint"]}),
    runChecks: () => assert.fail("automatic execution"),
  };
  const { runPostTurnValidation } = await load("agent/validation-coordinator", {}, {
    "./validation-policy": policy,
    "../stores/workspace": {useWorkspace: {getState: () => workspace}},
  });
  let reason;
  await runPostTurnValidation({project: "A", workMode: "build", editedFiles: ["a.ts"],
    onReport: (_, message) => { reason = message; }});
  assert.match(reason, /YAML tasks/);
});

test("Edit Tasks uses the existing YAML filename and ignores late opens in another project", async () => {
  let active = "A";
  const files = new Set([".ce-ade/tasks.yaml"]);
  const opened = [], writes = [];
  const { openTaskConfiguration } = await load("open-task-configuration", {}, {
    "./paths": {projectKey: key => key},
    "./stores/editor": {useEditor: {getState: () => ({project: active, openFile: path => opened.push(path)})}},
    "./stores/tasks": {useTasks: {getState: () => ({load() {}})}},
    "./stores/workspace": {useWorkspace: {getState: () => ({discover() {}})}},
    "./workbench-client": {
      statPath: async (_, path) => ({exists: files.has(path)}),
      writeTextFile: async options => writes.push(options),
    },
    "./tree": {messageOf: String},
  });
  await openTaskConfiguration("A", assert.fail);
  files.add(".ce-ade/tasks.yml");
  await openTaskConfiguration("A", assert.fail);
  const late = openTaskConfiguration("A", assert.fail);
  active = "B";
  await late;
  assert.deepEqual(opened, [".ce-ade/tasks.yaml", ".ce-ade/tasks.yml"]);
  assert.equal(writes.length, 0);
  files.clear();
  await openTaskConfiguration("B", assert.fail);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, ".ce-ade/tasks.yml");
  assert.match(writes[0].text, /command:/);
});

test("workspace refresh retains the newest YAML snapshot and isolates project preferences", async () => {
  const runtime = await load("runtime/task-config");
  let finish, reads = 0;
  const { useWorkspace } = await load("stores/workspace", {}, {
    zustand: {create(init) {
      let state = init(update => { state = {...state, ...update(state)}; }, () => state);
      return {getState: () => state};
    }},
    "../runtime/task-config": runtime,
    "../paths": {projectKey: key => key},
    "../workspace-state": {readState: () => null, writeState() {}},
    "../workbench-client": {
      onValidationProgress() {},
      workspaceDiscover: async project => {
        if (project === "A" && ++reads === 1) await new Promise(resolve => { finish = resolve; });
        return {root: project, taskConfigFile: project === "B" ? null : ".ce-ade/tasks.yaml", validation: {}};
      },
    },
  });
  const {discover, setPrefs} = useWorkspace.getState();
  const first = discover("A");
  await Promise.resolve();
  setPrefs("A", {selectedCheckIds: ["lint"]});
  const next = discover("A", true);
  await discover("B");
  finish();
  await Promise.all([first, next]);
  const {profiles, prefs} = useWorkspace.getState();
  assert.equal(reads, 2);
  assert.equal(profiles.A.taskConfigFile, ".ce-ade/tasks.yaml");
  assert.equal(profiles.B.taskConfigFile, null);
  assert.deepEqual(prefs.A.selectedCheckIds, ["lint"]);
  assert.equal(prefs.B.selectedCheckIds, null);
});
