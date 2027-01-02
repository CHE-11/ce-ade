import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import ts from "../../../node_modules/typescript/lib/typescript.js";

test("new tab keys follow displayed actions and grouped shells", async () => {
  const source = await readFile(new URL("../../components/Panels/TerminalPanel/TerminalShellControl.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + "\nexport { TerminalShellMenu };", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  const items = [];
  function jsx(type, props) {
    if (type === "ContextMenuItem") items.push({ ...props, click: props.onClick });
    return props;
  }
  const imports = { jsx, jsxs: jsx, ContextMenuItem: "ContextMenuItem", domId: (prefix, id) => prefix + id };
  vm.runInNewContext(outputText, { exports, require: () => imports });
  const chosen = [];
  const menu = exports.TerminalShellMenu({
    id: "new", anchor: { x: 100, right: 100, y: 40 }, onClose() {},
    menuActions: ["chat", "browser", "terminal"].map(id => ({ id, run: () => chosen.push(id) })),
    options: [{ group: "Unix", id: "bash" }, { group: "Windows", id: "cmd" }],
    onChoose: option => chosen.push(option.id),
  });
  assert.equal(menu.alignRight, true);
  assert.deepEqual(items.map(item => (item.trailing.children.at?.(-1)?.children ?? item.trailing.children)), ["1", "2", "3", "4", "5"]);
  const press = (key, extra = {}) => menu.onKeyDown({
    key, nativeEvent: {}, currentTarget: { querySelectorAll: () => items }, preventDefault() {}, stopPropagation() {}, ...extra,
  });
  for (const key of "123456") press(key);
  press("1", { ctrlKey: true });
  press("2", { repeat: true });
  assert.deepEqual(chosen, ["chat", "browser", "terminal", "cmd", "bash"]);
});

test("named and icon-only tabs keep provider before status", async () => {
  const source = await readFile(new URL("../../components/Editor/EditorTabs.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const tabs = Object.fromEntries(["agent", "browser", "terminal", "settings", "file", "docs"].map(kind =>
    [kind, { id: kind, kind, path: "test.ts", agent: "codex", session: "chat", cwd: "repo" }]));
  const group = { id: "g", active: "agent", tabs: Object.keys(tabs) };
  const nodes = new Map();
  const settings = { iconOnlyTabs: false, showIconNamesOnHover: false, tabStyle: { showTitle: true, width: 0, padding: 12, verticalPadding: 0, textSize: 12 } };
  function jsx(type, props) {
    if (typeof type === "function") return type(props);
    if (props.id) nodes.set(props.id, { type, ...props });
    return props;
  }
  const imports = {
    memo: fn => fn, use: () => null, useMemo: fn => fn(), useCallback: fn => fn, useShallow: fn => fn,
    useState: initial => [initial, () => {}], useRef: current => ({ current }), useEffect() {}, useLayoutEffect() {},
    useActiveProject: () => ({ path: "repo" }),
    isExternalFile: () => false,
    useSettings: select => select(settings), useEditor: select => select({ tabs, groups: [group] }),
    useAgents: select => select({ project: "repo", active: { agent: "codex" }, sessions: [], activity: {}, states: {}, changed: {} }),
    usePlanChats: () => [imports.activityKey("repo", "codex", "chat")], useQuestionChats: () => [], useTabDraggingId() {}, useTabStripDropIndex() {},
    useRailStripDropIndex() {}, useTerminalStripDropIndex() {}, useFileErrors() {}, useDocumentSlice() {},
    sameProject: () => true, activityKey: (project, agent, session) => [project, agent, session].join("\0"), sessionKey: () => "chat", chatLabel: () => "Chat title",
    chatStatus: () => ({ kind: "running", label: "Running" }), hasAgentBrand: () => true, computerUseInAction: () => false,
    tabTitle: tab => tab.kind, domId: (prefix, id) => prefix + "-" + id, cn: () => "", jsx, jsxs: jsx,
  };
  const approvals = await readFile(new URL("../agent/use-approval-chats.ts", import.meta.url), "utf8");
  const pendingPermissions = {};
  vm.runInNewContext(ts.transpileModule(approvals, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, {
    exports: imports, require: () => ({ ...imports, useAgents: select => select({ pendingPermissions }) }),
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: () => new Proxy(imports, { get: (target, key) => target[key] ?? key }) });
  for (const enabled of [false, true, false]) {
    settings.iconOnlyTabs = enabled;
    nodes.clear();
    exports.EditorTabs({ group, project: "repo" });
    for (const kind of group.tabs) {
      assert.equal(nodes.has("editor-tab-title-" + kind), !enabled || ["file", "docs"].includes(kind));
    }
    assert.equal(nodes.get("editor-tab-status-agent").type, "Loader2");
    assert.equal(nodes.get("editor-tab-icon-agent").type, "AgentBrandIcon");
    assert.equal(nodes.get("editor-tab-archive-agent").type, "button");
    const ids = [];
    const walk = (node) => {
      if (!node) return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (node.id) ids.push(node.id);
      walk(node.children);
    };
    walk(nodes.get("editor-tab-agent"));
    assert.ok(ids.indexOf("editor-tab-icon-agent") < ids.indexOf("editor-tab-status-agent"));
    assert.match(source, /editor-tab-archive[\s\S]*absolute top-0 left-0[\s\S]*size-3[\s\S]*opacity-0[\s\S]*group-hover:opacity-100/);
    assert.doesNotMatch(source, /editor-tab-provider-face/);
    assert.doesNotMatch(source, /group-hover:opacity-0/);
    if (enabled) {
      assert.equal(nodes.get("editor-tab-agent").title, "Chat title - chat");
      assert.equal(nodes.get("editor-tab-settings")["aria-label"], "settings");
    }
  }
  const command = { source: "acp", project: "repo", agent: "codex", session: "chat", toolCall: { kind: "execute" }, reason: "Flagged by Always Ask: vault" };
  pendingPermissions.background = { ...command, project: "other" };
  for (const source of ["acp", "task"]) {
    pendingPermissions.request = { ...command, source };
    nodes.clear();
    exports.EditorTabs({ group, project: "repo" });
    assert.ok(nodes.has("editor-tab-approval-agent"), source);
    assert.equal(nodes.has("editor-tab-status-agent"), false);
    delete pendingPermissions.request;
    nodes.clear();
    exports.EditorTabs({ group, project: "repo" });
    assert.equal(nodes.get("editor-tab-status-agent").type, "Loader2");
  }
  imports.chatStatus = () => ({ kind: "done", label: "Done" });
  for (const enabled of [true, false]) {
    settings.iconOnlyTabs = enabled;
    nodes.clear();
    exports.EditorTabs({ group, project: "repo" });
    assert.equal(nodes.get("editor-tab-plan-agent").type, "AgentPlanIcon");
    assert.equal(nodes.has("editor-tab-status-agent"), false);
    assert.equal(nodes.has("editor-tab-icon-agent"), true);
  }
  imports.usePlanChats = () => [];
  settings.iconOnlyTabs = true;
  settings.showIconNamesOnHover = true;
  nodes.clear();
  exports.EditorTabs({ group, project: "repo" });
  for (const kind of group.tabs) {
    assert.equal(nodes.has("editor-tab-title-" + kind), true);
  }
  assert.match(source, /editor-tab-hover-names/);
  assert.match(source, /editor-tab-menu-hover-names/);
  assert.match(source, /disabled=\{!namesHidden\}/);
  settings.showIconNamesOnHover = false;
  settings.tabStyle = { showTitle: false, width: 144, padding: 6, verticalPadding: 8, textSize: 16 };
  nodes.clear();
  exports.EditorTabs({ group, project: "repo" });
  const file = nodes.get("editor-tab-file");
  assert.equal(nodes.get("editor-tab-status-agent").type, "CircleCheck");
  assert.equal(nodes.has("editor-tab-title-file"), false);
  assert.equal(file["aria-label"], "file");
  assert.equal(file.style.width, 144);
  assert.equal(file.style.fontSize, "1rem");
  assert.equal(file.style.paddingLeft, 6);
  assert.equal(file.style.paddingBlock, 8);
  assert.equal(nodes.get("editor-tabs-g").style.height, "calc(2.25rem + 16px)");

  // API tabs can create another API conversation without an open project.
  let created = 0;
  imports.use = () => ({ newChat: () => created++ });
  tabs.apiChat = { kind: "apiChat", id: "apiChat", key: "one", title: "Example" };
  group.tabs.push("apiChat");
  group.active = "apiChat";
  nodes.clear();
  exports.EditorTabs({ group, project: "" });
  const create = nodes.get("editor-tab-new-g");
  assert.equal(create.disabled, false);
  assert.equal(create.label, "New API chat");
  create.onOpen();
  assert.equal(created, 1);
  assert.equal(nodes.get("editor-tab-icon-apiChat").type, "MessageSquare");
});

async function chatLabels(tabs, state, agentSessions) {
  const source = await readFile(new URL("../../components/Editor/EditorTabs.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + "\nexport { useChatLabels };", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  let cache;
  const effects = [];
  const imports = {
    memo: fn => fn, useMemo: fn => fn(), useAgents: select => select(state),
    useState: () => [cache, update => { cache = update(cache); }],
    useEffect: fn => effects.push(fn), sameProject: (a, b) => a === b,
    sessionKey: (agent, name) => agent + "/" + name, agentSessions,
    ...await import("../agent-summary.ts"),
  };
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: () => imports });
  function render(project = "repo") {
    return tabs.map(exports.useChatLabels(project, tabs));
  }
  return { render, effects };
}

test("restored tabs recover missing and placeholder titles together without selecting each chat", async () => {
  const tabs = [1, 2, 3, 4].map(n => ({
    kind: "agent", agent: "codex", session: `chat-4347e663-dcee-4343-9abd-1bdf250c108${n}`,
  }));
  const state = { project: "repo", active: { agent: "codex" }, sessions: [
    { name: tabs[1].session, title: null, requestSummary: null },
    { name: tabs[2].session, title: "Live rename" },
    { name: tabs[3].session, empty: true },
  ] };
  const reads = [];
  const { render, effects } = await chatLabels(tabs, state, async (project, agent, includeClosed) => {
    reads.push([project, agent]);
    return [
      { name: tabs[0].session, title: "Markdown editing", requestSummary: "Original request", closed: true },
      { name: tabs[1].session, requestSummary: "Link previews" },
      { name: tabs[2].session, title: "Older name" },
      { name: tabs[3].session, empty: true },
    ].filter(row => includeClosed || !row.closed);
  });
  state.sessionsLoading = true;
  render();
  effects.splice(0).forEach(effect => effect());
  assert.deepEqual(reads, []);
  state.sessionsLoading = false;
  render();
  effects.splice(0).forEach(effect => effect());
  await new Promise(resolve => setImmediate(resolve));
  const expected = ["Markdown editing", "Link previews", "Live rename", "New Agent Conversation"];
  assert.deepEqual(render(), expected);
  assert.deepEqual(reads, [["repo", "codex"]]);
  effects.splice(0).forEach(effect => effect()?.());
  state.sessions = tabs.map(tab => ({ name: tab.session, title: null }));
  assert.deepEqual(render(), expected);
  assert.deepEqual(render("other"), tabs.map(() => "New Agent Conversation"));
});

test("a failed title lookup keeps the last name, but a confirmed empty draft can clear it", async () => {
  const session = "chat-4347e663-dcee-4343-9abd-1bdf250c108a";
  const tabs = [{ kind: "agent", agent: "codex", session }];
  const state = { project: "repo", active: { agent: "codex" }, sessions: [{ name: session, title: "Notes" }] };
  let reads = 0;
  const { render, effects } = await chatLabels(tabs, state, async () => {
    if (++reads === 1) throw new Error("List unavailable");
    return [{ name: session, empty: true }];
  });
  async function refresh() {
    render();
    effects.splice(0).forEach(effect => effect());
    await new Promise(resolve => setImmediate(resolve));
  }
  await refresh();
  assert.equal(reads, 0);
  state.sessions = [];
  await refresh();
  assert.deepEqual(render(), ["Notes"]);
  effects.length = 0;
  state.summaryStamp = "repo\0renamed";
  await refresh();
  assert.deepEqual(render(), ["New Agent Conversation"]);
});

test("chat titles survive provider switches in both directions while lists reload", async () => {
  const tabs = ["codex", "claude"].map(agent => ({ kind: "agent", agent, session: "shared" }));
  const state = { project: "repo", active: { agent: "codex" }, sessions: [{ name: "shared", title: "First" }] };
  const { render, effects } = await chatLabels(tabs, state, async () => [{ name: "shared", title: "Second" }]);
  render();
  effects.splice(0).forEach(effect => effect());
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(render(), ["First", "Second"]);
  effects.length = 0;
  state.active.agent = "claude";
  state.sessions = [];
  assert.deepEqual(render(), ["First", "Second"]);
  effects.splice(0).forEach(effect => effect()?.());
  state.sessions = [{ name: "shared", title: "Renamed" }];
  assert.deepEqual(render(), ["First", "Renamed"]);
  effects.splice(0).forEach(effect => effect()?.());
  state.active.agent = "codex";
  state.sessions = [];
  assert.deepEqual(render(), ["First", "Renamed"]);
  assert.deepEqual(render("other"), ["shared", "shared"]);
});

// Exercise EditorGroup's JSX decisions without creating native WebViews or Monaco.
async function editorComponents(state, jsx, overrides = {}) {
  const source = await readFile(new URL("../../components/Editor/EditorArea.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + "\nexport { EditorGroup };", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  const imports = {
    lazy: (await import("react")).lazy,
    isMarkdownDocument: (await import("../markdown-links.ts")).isMarkdownDocument,
    isExcalidrawPath: () => false,
    isExternalFile: () => false,
    memo: fn => fn, useEffect() {}, useMemo: fn => fn(), useShallow: fn => fn,
    useState: initial => [initial, () => {}],
    useRef: current => ({ current }), useCallback: fn => fn,
    useDocumentSlice: (path, select) => select(path === null ? undefined : state.docs[path]),
    useSettings: select => select({}),
    useEditor: select => select(state), cn: () => "", domId: id => id, jsx, jsxs: jsx,
    ...overrides,
  };
  vm.runInNewContext(outputText, { exports, require: () => new Proxy(imports, {
    get: (target, key) => target[key] ?? key,
  }) });
  return exports;
}

test("Markdown mode follows the workspace across tabs and project remounts until changed", async () => {
  const paths = ["README.md", "guide.mdx", "code.ts"];
  const group = { id: "g", tabs: paths };
  const state = {
    groups: [group], tree: { kind: "group", id: group.id }, activeGroup: group.id,
    tabs: Object.fromEntries(paths.map(path => [path, { kind: "file", id: path, path }])),
    docs: Object.fromEntries(paths.map(path => [path, { status: "ready" }])),
  };
  const saved = new Map();
  const hooks = [];
  let cursor, nodes;
  function jsx(type, props) {
    if (type.name === "EditorBranch" || type.name === "EditorGroup") return type(props);
    nodes.set(type, props);
    return props;
  }
  const { EditorArea } = await editorComponents(state, jsx, {
    documentModel: () => ({}),
    readState: (key, fallback) => saved.get(key) ?? fallback,
    writeState: (key, value) => saved.set(key, value),
    useState(initial) {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial;
      return [hooks[i], value => { hooks[i] = value; }];
    },
  });
  function render(project, path, mode) {
    group.active = path;
    cursor = 0;
    nodes = new Map();
    EditorArea({ project, workspace: {} });
    const toolbar = nodes.get("MarkdownToolbar");
    assert.equal(toolbar?.mode, mode);
    assert.equal(nodes.get("CodeEditor").visible, !mode || mode === "edit");
    assert.equal(nodes.get("MarkdownPreview")?.view.live, !mode || mode === "edit" ? undefined : mode === "live");
    return toolbar;
  }

  render("a", "README.md", "edit").onMode("read");
  render("a", "code.ts");
  render("a", "guide.mdx", "read").onMode("live");
  hooks.length = 0;
  render("b", "README.md", "live").onMode("edit");
  hooks.length = 0;
  render("a", "guide.mdx", "edit");
});

test("each pane emits only its selected chat, utility or ready code host", async () => {
  const tabs = Object.fromEntries(Array.from({length: 30}, (_, i) => [i, {kind:"agent", id:String(i), session:String(i)}]));
  for (const kind of ["file", "docs", "settings", "shortcuts", "view"]) tabs[kind] = {kind, id:kind, path:"sample"};
  const state = { tabs, docs: { sample: { status: "ready" } } };
  const hosts = [];
  function jsx(type, props) {
    if (["AgentChat","CodeEditor","DocsWindow","SettingsWindow","ShortcutsPanel","ViewTab"].includes(type)) hosts.push(type);
    return props;
  }
  const { EditorGroup } = await editorComponents(state, jsx);
  function pane(active) {
    EditorGroup({group: {id: active, active, tabs: Object.keys(tabs)}, workspace: {}});
  }
  pane("0");
  pane("file");
  assert.deepEqual(hosts.splice(0), ["AgentChat","CodeEditor"]);
  for (const id of ["29","docs","settings","shortcuts","view"]) pane(id);
  assert.deepEqual(hosts.splice(0), ["AgentChat","ViewTab"]);
  state.docs.sample.status = "loading";
  pane("file");
  assert.deepEqual(hosts, []);
});

test("editor and standalone PTYs open independently, stale panel tasks cannot start", async () => {
  const source = await readFile(new URL("../../components/Panels/TerminalPanel/TerminalPanelView.tsx", import.meta.url), "utf8");
  const {outputText} = ts.transpileModule(source, {
    compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX},
  });
  const opened = [], closed = [], effects = [];
  let screens = 0, attached = 0, listeners = 0, emulators = 0, elements = 0;
  let inspect, exit, input;
  const noop = () => {};
  const events = {addEventListener(){ listeners++; }, removeEventListener(){ listeners--; }};
  const disposable = {dispose:noop};
  const sessions = await readFile(new URL("../terminal-session.ts", import.meta.url), "utf8");
  const registry = {};
  vm.runInNewContext(ts.transpileModule(sessions, {
    compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022},
  }).outputText, { exports: registry });
  const imports = {
    ...registry, setTerminalVisible:noop,
    jsx: (_, props) => { if (props.ref) props.ref.current = {...events, appendChild(){ attached++; }}; },
    jsxs:noop, memo:fn => fn, useEffect:(fn, deps) => effects.push({fn, deps}), useViewMetrics:noop,
    useRef:current => ({current}), useState:x => [x, noop], useSyncExternalStore:(_,read) => read(),
    cn:noop, cssColor:noop, scaleByZoom:x=>x, currentTerminalMetrics:()=>({fontSize:12,lineHeight:100}),
    Terminal:class {
      constructor(){ emulators++; }
      options = {};
      open(){ screens++; }
      loadAddon(){}
      onData(handler){input = handler; return disposable;}
      registerLinkProvider(){return disposable;}
      attachCustomKeyEventHandler(){}
      dispose(){}
    },
    FitAddon:class {}, SearchAddon:class {onDidChangeResults(){return disposable;}},
    useEditor:{getState:()=>({tabs:{editor:{kind:"terminal",key:"tab"}}})},
    useTerminals:{getState:()=>({terminals:[{key:"task",sessionKey:"new"}]})},
    startTerminalOutput:async()=>{}, openTerminal:async()=>({id:1,shell:"pwsh"}),
    closeTerminal:id=>closed.push(id),
    subscribeTerminalOutput:(_id, _write, options)=>{ inspect = options.onInspect; return noop; },
    subscribeTerminalExit:(_id, notify)=>{ exit = notify; return noop; },
    setTerminalInspector:noop, terminalExitNote:()=> "done",
    clearTerminalQueue:noop, holdTerminalOutput:noop, observeResize:()=>noop,
    messageOf:String,
  };
  const exports = {};
  vm.runInNewContext(outputText,{exports,require:()=>imports,TextDecoder,
    window:{...events,clearTimeout},document:{hidden:false,createElement:()=>{ elements++; return {remove(){attached--;}}; }}});
  function runEffect(...deps) {
    return effects.find(effect => effect.deps?.length === deps.length && deps.every((v, i) => effect.deps[i] === v)).fn();
  }
  async function mount(props) {
    effects.length = 0;
    const host = exports.TerminalPanelView({...props,visible:false,onOpened:key=>opened.push(key),onError:assert.fail});
    assert.equal(host, null);
    const dispose = runEffect(props.terminalKey, props.panelSessionKey, props.editorTabId);
    await new Promise(resolve => setImmediate(resolve));
    return dispose;
  }
  const stop = await mount({terminalKey:"tab",editorTabId:"editor"});
  assert.equal(screens,0);
  stop();
  (await mount({terminalKey:"standalone"}))();
  (await mount({terminalKey:"task",panelSessionKey:"old"}))();
  const eventsSeen = [];
  const stopTask = await mount({terminalKey:"task",panelSessionKey:"new",readyPattern:"Finished dev profile",
    onReady:key=>eventsSeen.push(key),onExit:(_key,code)=>eventsSeen.push(code)});
  inspect(Buffer.from("Finished de"));
  inspect(Buffer.from("v profile"));
  inspect(Buffer.from("Finished dev profile"));
  exit(0);
  assert.deepEqual(eventsSeen, ["task", 0]);
  stopTask();
  assert.equal(emulators,0);
  assert.equal(elements,0);
  assert.deepEqual(opened,["tab","standalone","task"]);
  assert.equal(closed.length,3);
  effects.length = 0;
  const used = [];
  exports.TerminalPanelView({terminalKey:"tab",editorTabId:"editor",visible:true,onOpened:noop,onError:assert.fail,
    onFirstInput:key=>used.push(key)});
  const dispose = runEffect("tab", undefined, "editor");
  for (let i=0; i<30; i++) {
    const detach = runEffect(true, "tab", undefined, "editor");
    assert.equal(attached,1);
    detach();
    assert.equal(attached,0);
    assert.equal(listeners,0);
  }
  assert.equal(screens,1);
  input("\x1b[1;4R");
  assert.deepEqual(used, []);
  input("unsubmitted");
  input(" text");
  assert.deepEqual(used, ["tab"]);
  assert.equal(emulators,1);
  assert.equal(elements,1);
  dispose();
});
