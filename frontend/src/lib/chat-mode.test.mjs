import assert from "node:assert/strict";
import test from "node:test";
import { restoreTabs, selectChat, closeChat, toggleChatGroup, UNFILED, chatRows } from "./stores/chat-mode.ts";

test("a project-free draft survives closing, restart and reopening with attachments", () => {
  const first = restoreTabs([]);
  const tab = first.tabs[0];
  assert.equal(tab.project, UNFILED);
  tab.draft = "Unsent";
  tab.attachments = [{ path: "sample.png", folder: false }];
  const closed = closeChat(first, tab.key);
  const restored = restoreTabs([], JSON.parse(JSON.stringify(closed)));
  const [row] = chatRows(restored, {})[UNFILED];
  assert.equal(row.title, "Unsent");
  const opened = selectChat(restored, UNFILED, row.id);
  assert.deepEqual(opened.tabs.find(t => t.key === opened.active), tab);
  assert.deepEqual(opened.closedDrafts, []);
  assert.equal(selectChat(opened, UNFILED, row.id).tabs.length, opened.tabs.length);
});

test("recents prioritize use and merge an unsent reply into its existing chat", () => {
  const state = restoreTabs([]);
  Object.assign(state.tabs[0], { id: "a", draft: "reply" });
  state.lastUsed = { a: 3 };
  const history = { [UNFILED]: [{ id: "b", updatedAt: 2 }, { id: "a", updatedAt: 1 }] };
  const rows = chatRows(closeChat(state, state.active), history)[UNFILED];
  assert.deepEqual(rows.map(row => row.id), ["a", "b"]);
  assert.equal(rows[0].draft, "reply");
});

test("switching projects and reopening history preserves drafts without duplicating tabs", () => {
  const initial = restoreTabs(["a", "b"]);
  const first = initial.tabs[0];
  first.id = "saved";
  first.draft = "unfinished";
  first.attachments = [{ path: "notes.txt", folder: false, selection: null }];
  const other = selectChat(initial, "b");
  assert.deepEqual(other.tabs[1].attachments, []);
  const restored = restoreTabs(["a", "b"], JSON.parse(JSON.stringify(other)));
  const again = selectChat(restored, "a", "saved");
  assert.equal(again.active, first.key);
  assert.equal(again.tabs.length, 2);
  assert.deepEqual(again.tabs[0], first);
  assert.deepEqual(restoreTabs(["other"], restored).tabs.map(t => t.project), ["other"]);
});

test("close activates an adjacent tab, then opens a new empty chat in the same project", () => {
  const original = restoreTabs(["a"]);
  const second = selectChat(original, "a", undefined, true);
  const third = selectChat(second, "a", undefined, true);
  const next = closeChat({ ...third, active: second.active }, second.active);
  assert.equal(next.active, third.active);
  const last = closeChat(next, third.active);
  assert.equal(last.active, original.active);
  const fresh = closeChat(last, last.active);
  assert.notEqual(fresh.active, last.active);
  assert.equal(fresh.tabs[0].project, "a");
  assert.equal(fresh.tabs[0].draft, "");
});

test("Chat Mode restores the right sidebar width and defaults older layouts", () => {
  const legacy = { tabs: [], active: "", sidebar: 240, editor: 420, collapsed: [] };
  assert.equal(restoreTabs([], legacy).toolsWidth, 390);
  assert.equal(restoreTabs([], JSON.parse(JSON.stringify({ ...legacy, toolsWidth: 510 }))).toolsWidth, 510);
  assert.equal(restoreTabs([], { ...legacy, toolsWidth: 900 }).toolsWidth, 720);
  assert.equal(restoreTabs([], { ...legacy, toolsWidth: 120 }).toolsWidth, 280);
});

test("a late completion updates only the original Chat Mode tab and uses its storage scope", async () => {
  const { readFile } = await import("node:fs/promises");
  const { default: ts } = await import("typescript");
  const source = await readFile(new URL("./stores/ai-chat.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source.replaceAll("import.meta.env.DEV", "false"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const reply = Promise.withResolvers();
  const started = Promise.withResolvers();
  const calls = [];
  let emit;
  const conversation = { id: "first", project: "a", messages: [] };
  const modules = {
    zustand: await import("zustand"),
    "../ai-chat-mentions": { attachmentsForChatSend: async (_text, _project, attachments, scoped) => {
      assert.equal(scoped, true);
      return attachments;
    } },
    "../standalone-context": await import("./standalone-context.ts"),
    "../use-online": { subscribeOnline: () => () => {} },
    "../ai-chat-gateway": { streamGatewayReply: () => { started.resolve(); return reply.promise; } },
    "../ai-chat-models": { hiddenAiChatModels: () => [], chosenAiChatModel: () => "model" },
    "./settings": { useSettings: { getState: () => ({ aiChat: { models: {} } }) } },
    "../chat-client": {
      aiChatWatch: async () => {},
      listenAiChatEvents: async fn => { emit = fn; return () => {}; },
      listenAiChatChanged: async () => () => {},
      aiChatSend: async request => {
        calls.push(request.chatFolder);
        return { turnId: "turn", conversation };
      },
      aiChatComplete: async event => emit(event),
      aiChatLoad: async (id, folder) => {
        calls.push(folder);
        return { ...conversation, id, messages: [{ text: "answer" }] };
      },
    },
  };
  const api = {};
  new Function("require", "exports", "window", outputText)(id => modules[id] ?? {}, api, new EventTarget());
  const agent = api.useAiChat;
  agent.setState({ draft: "agent", refresh: async () => {} });
  const stop = api.startAiChatPump();
  const a = api.createChatSession("settings").useAiChat;
  const b = api.createChatSession("settings").useAiChat;
  a.setState({ project: "a", draft: "question", refresh: async () => {} });
  const pending = a.getState().send();
  await started.promise;
  b.setState({ project: "b", draft: "other" });
  reply.resolve("answer");
  await pending;
  assert.equal(a.getState().conversation.messages[0].text, "answer");
  assert.equal(a.getState().phase, "idle");
  assert.deepEqual(calls, ["settings", "settings"]);
  assert.equal(b.getState().draft, "other");
  assert.equal(b.getState().conversation, null);
  assert.equal(agent.getState().draft, "agent");
  assert.equal(agent.getState().conversation, null);
  stop();
});

async function loadHelper(file, imports = {}, globals = {}, extension = ".ts") {
  const { readFile } = await import("node:fs/promises");
  const { default: ts } = await import("typescript");
  const { runInNewContext } = await import("node:vm");
  const source = await readFile(new URL("./" + file + extension, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: file + extension,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  runInNewContext(outputText, { exports, require: id => imports[id], ...globals });
  return exports;
}

test("Chat Mode shows its status bar in managed and local layouts outside Zen mode", async () => {
  const element = (type, props) => ({ type, props });
  const statusBar = () => null;
  const { ChatMode } = await loadHelper("../components/ChatMode/ChatMode", {
    react: { useState: initial => [initial, () => {}], useEffect: () => {} },
    "../StatusBar/WorkbenchStatusBar": { ChatModeStatusBar: statusBar },
    "./LocalChatWorkspace": {},
    "react/jsx-runtime": { jsx: element, jsxs: element },
  }, {}, ".tsx");
  const updates = {};
  const onOpenEditorSettings = () => {};
  const props = { visible: true, showStatusBar: true, updates, onOpenEditorSettings };
  const footer = layout => ChatMode({ ...props, ...layout }).props.children.find(node => node?.type === statusBar);

  assert.equal(footer({ folder: "settings" }).props.updates, updates);
  assert.equal(footer({ localRoot: "workspace" }).props.onOpenEditorSettings, onOpenEditorSettings);
  assert.equal(footer({ folder: "settings", visible: false }), undefined);
  assert.equal(footer({ localRoot: "workspace", showStatusBar: false }), undefined);
});

test("project headers show counts and collapse independently across layout restores", async () => {
  const render = (type, props) => typeof type === "function" ? type(props) : props;
  let menu = null;
  let action;
  let attached;
  const { ChatModeSidebar } = await loadHelper("../components/ChatMode/ChatModeSidebar", {
    react: { useState: () => [menu, next => { menu = next; }], useEffect: () => {} },
    "../ContextMenu": {},
    "@/lib/stores/chat-mode": { UNFILED },
    "react/jsx-runtime": { jsx: render, jsxs: render },
    "lucide-react": {},
    "@/lib/cn": { cn: (...classes) => classes.filter(Boolean).join(" ") },
  }, { HTMLInputElement: class {} }, ".tsx");
  const projects = [{ id: "a", name: "First" }, { id: "b", name: "Second" }];
  let state = restoreTabs(["a", "b"]);
  let created;
  function sidebar() {
    const nodes = new Map();
    function visit(node) {
      if (Array.isArray(node)) node.forEach(visit);
      else if (node && typeof node === "object") {
        if (node.id) nodes.set(node.id, node);
        visit(node.children);
      }
    }
    visit(ChatModeSidebar({
      visible: true, act: next => { action = next; }, attach: (...args) => { attached = args; },
      projects, state, history: { a: [{ id: "one", title: "One" }], b: [] },
      files: { a: ["notes.txt", "plan.txt"], b: [] },
      newChat: id => { created = id; },
      toggleGroup: (id, group) => { state = toggleChatGroup(state, id, group); },
    }));
    return nodes;
  }
  let view = sidebar();
  assert.equal(view.get("chat-group-a-count").children, 1);
  assert.equal(view.get("files-group-a-count").children, 2);
  assert.equal(view.get("chat-group-b-count").children, 0);
  view.get("chat-group-a-toggle").onClick();
  view = sidebar();
  assert.equal(view.get("chat-group-a-toggle")["aria-expanded"], false);
  assert.equal(view.get("chat-group-a-count").children, 1);
  assert.equal(view.has("history-open-one"), false);
  assert.equal(view.get("files-group-a-toggle")["aria-expanded"], true);
  assert.equal(view.get("chat-group-b-toggle")["aria-expanded"], true);
  view.get("new-chat-a").onClick();
  assert.equal(created, "a");
  state = restoreTabs(["a", "b"], JSON.parse(JSON.stringify(state)));
  assert.equal(sidebar().get("chat-group-a-toggle")["aria-expanded"], false);
  sidebar().get("chat-group-a-toggle").onClick();
  assert.equal(sidebar().has("history-open-one"), true);
  function runMenu(target, item) {
    const event = { target: {}, clientX: 12, clientY: 34,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
    sidebar().get(target).onContextMenu(event);
    assert.ok(event.defaultPrevented && event.stopped);
    sidebar().get("chat-sidebar-menu-" + item).onClick();
    assert.equal(menu, null);
  }
  runMenu("chat-project-b", "new-chat");
  assert.equal(created, "b");
  runMenu("history-row-one", "rename-chat");
  assert.equal(action.id, "one");
  runMenu("chat-file-a-1", "attach-to-chat");
  assert.deepEqual(attached, ["a", "plan.txt"]);
  runMenu("chat-sidebar", "new-project");
  assert.equal(action.kind, "createProject");
});

test("transcript menus distinguish blank space, messages and selected text", async () => {
  const state = { phase: "idle", conversation: { messages: [] } };
  const nodes = new Map();
  const hooks = [];
  let index, copied, selection, chatFolder = "chat";
  const render = (_, props) => { if (props.id) nodes.set(props.id, props); };
  class Element {
    closest(selector) {
      return selector === "[data-ai-chat-row]" && this.row ? { dataset: { aiChatRow: this.row } } : null;
    }
  }
  const { AiChatTranscript } = await loadHelper("../components/SidePanels/AiChat/AiChatTranscript", {
    react: {
      memo: fn => fn, useEffect() {}, useLayoutEffect() {}, useRef: current => ({ current }),
      useState(initial) {
        const key = index++;
        if (!(key in hooks)) hooks[key] = initial;
        return [hooks[key], value => { hooks[key] = value; }];
      },
    },
    "react/jsx-runtime": { jsx: render, jsxs: render },
    "./ChatSession": { useChatSession: () => ({ chatFolder, scroll: {}, useAiChat: read => read(state) }) },
    "@/lib/agent-transcript-rows": { TRANSCRIPT_VIRTUAL_THRESHOLD: 10 },
    "../../ContextMenu": {}, "lucide-react": {},
  }, {
    Element, window: { getSelection: () => selection },
    navigator: { clipboard: { writeText: async text => { copied = text; } } },
  }, ".tsx");
  function draw() {
    nodes.clear();
    index = 0;
    AiChatTranscript({ sid: id => id, visible: true, onCopyConversation: () => { copied = "all"; } });
  }
  function open(row) {
    draw();
    nodes.get("ai-chat-transcript").onContextMenu({
      target: Object.assign(new Element(), { row }), currentTarget: { contains: () => true },
      preventDefault() {}, stopPropagation() {},
    });
    draw();
  }
  open();
  assert.ok(nodes.has("ai-chat-focus-composer"));
  assert.equal(nodes.get("ai-chat-copy-conversation").disabled, true);
  assert.ok(!nodes.has("ai-chat-copy-message"));
  state.conversation.messages.push({ id: "a", role: "user", text: "first\nsecond", attachments: [] });
  open("a");
  assert.ok(nodes.has("ai-chat-edit-message"));
  nodes.get("ai-chat-copy-quote").onClick();
  assert.equal(copied, "> first\n> second");
  selection = { anchorNode: {}, toString: () => "second" };
  open("a");
  nodes.get("ai-chat-copy-quote").onClick();
  assert.equal(copied, "> second");
  selection = null;
  open();
  nodes.get("ai-chat-copy-conversation").onClick();
  assert.equal(copied, "all");
  chatFolder = null;
  open();
  assert.ok(!nodes.has("ai-chat-message-menu"));
});

test("the tab strip plus button creates a chat in the current project without forwarding the click event", async () => {
  let add;
  function render(_type, props) {
    if (props.id === "chat-tab-add") add = props.onClick;
    return props;
  }
  const { ChatModeTabs } = await loadHelper("../components/ChatMode/ChatModeTabs", {
    react: { useRef: () => ({}), useEffect: () => {} },
    "react/jsx-runtime": { jsx: render, jsxs: render },
    "lucide-react": {},
    "@/lib/cn": { cn: () => "" },
    "../Editor/TabStripActions": { TabStripActions: () => null },
  }, {}, ".tsx");
  let state = restoreTabs(["project"]);
  state.tabs[0].draft = "keep";
  ChatModeTabs({
    state, titles: {}, busy: new Set(),
    tools: { tabs: [], active: null },
    create: (project = "project") => { state = selectChat(state, project, undefined, true); },
  });
  add({ type: "click" });
  assert.equal(state.tabs[1].project, "project");
  assert.equal(state.active, state.tabs[1].key);
  assert.equal(state.tabs[0].draft, "keep");
});

test("Chat Mode tool tabs activate and close independently of the saved conversation", async () => {
  const nodes = new Map();
  const render = (_type, props) => {
    if (props.id) nodes.set(props.id, props);
    return props;
  };
  const { ChatModeTabs } = await loadHelper("../components/ChatMode/ChatModeTabs", {
    react: { useRef: () => ({}), useEffect: () => {} },
    "react/jsx-runtime": { jsx: render, jsxs: render },
    "lucide-react": {},
    "@/lib/cn": { cn: () => "" },
    "../Editor/TabStripActions": { TabStripActions: () => null },
  }, {}, ".tsx");
  const state = restoreTabs(["project"]);
  const actions = [];
  ChatModeTabs({
    state, titles: {}, busy: new Set(),
    tools: {
      tabs: [{ kind: "browser", id: "browser-id", title: "Example" }, { kind: "terminal", id: "shell", title: "PowerShell" }],
      active: "browser-id", select: id => actions.push(["select", id]), close: id => actions.push(["close", id]),
    },
  });
  assert.equal(nodes.get(`chat-select-${state.active}`)["aria-current"], false);
  assert.equal(nodes.get("chat-select-browser-id")["aria-current"], true);
  nodes.get("chat-select-shell").onClick();
  nodes.get("chat-close-browser-id").onClick();
  assert.deepEqual(actions, [["select", "shell"], ["close", "browser-id"]]);
});

test("the open right sidebar uses its saved width and grows with ArrowLeft", async () => {
  const render = (type, props) => ({ type, ...props });
  const runtime = { jsx: render, jsxs: render };
  const { Splitter } = await loadHelper("../components/Splitter", {
    "react/jsx-runtime": runtime, "../lib/cn": { cn: () => "" },
  }, {}, ".tsx");
  const { ChatModeRail } = await loadHelper("../components/ChatMode/ChatModeRail", {
    react: { useRef: () => ({}), useState: initial => [initial], useLayoutEffect: () => {} },
    "react/jsx-runtime": runtime, "lucide-react": {}, "@/lib/cn": { cn: () => "" },
    "@/lib/stores/chat-mode": { CHAT_TOOLS_WIDTH: { min: 280, default: 390, max: 720 } },
    "../Splitter": { Splitter },
  }, {}, ".tsx");
  let width = 510;
  const props = { width, resize: next => { width = next; }, skills: [] };
  assert.equal(ChatModeRail({ ...props, tool: null }).children[0], null);
  const [handle, panel] = ChatModeRail({ ...props, tool: "skills" }).children[0].children;
  assert.equal(panel.style.width, 510);
  const separator = handle.type(handle);
  separator.onKeyDown({ key: "ArrowLeft", preventDefault() {} });
  assert.equal(width, 526);
  separator.onDoubleClick();
  assert.equal(width, 390);
});

test("the skill rail expands nested folders and restores browsing after search", async () => {
  const state = [];
  let cursor;
  const render = (type, props) => ({ type, ...props });
  const { ChatModeRail } = await loadHelper("../components/ChatMode/ChatModeRail", {
    react: {
      useRef: () => ({}), useLayoutEffect() {}, useMemo: fn => fn(),
      useState(initial) {
        const i = cursor++;
        if (!(i in state)) state[i] = initial;
        return [state[i], value => { state[i] = value; }];
      },
    },
    "react/jsx-runtime": { jsx: render, jsxs: render }, "lucide-react": {},
    "@/lib/cn": { cn: () => "" }, "../Splitter": {},
    "@/lib/stores/chat-mode": { CHAT_TOOLS_WIDTH: { min: 280, max: 720 } },
    "@/lib/skill-tree": await loadHelper("skill-tree"),
    "@/lib/agent-slash": { slashCommands: () => [{ skillId: "a", id: "check" }] },
  }, {}, ".tsx");
  let inserted;
  function view() {
    cursor = 0;
    const nodes = {};
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (node?.type?.name === "Library") return visit(node.type(node));
      if (node?.id) nodes[node.id] = node;
      if (node?.children) visit(node.children);
    }
    visit(ChatModeRail({ tool: "skills", width: 390, insert: value => { inserted = value; },
      skills: [{ id: "a", folder: "tools/web/check", name: "Check", hasSkillFile: true }] }));
    return nodes;
  }
  const leaf = "mode-library-skill-tools%2Fweb%2Fcheck";
  const nested = "mode-library-folder-tools%2Fweb-toggle";
  view()["mode-library-folder-tools-toggle"].onClick();
  assert.equal(view()[nested]["aria-expanded"], false);
  view()["mode-library-search"].onChange({ target: { value: "check" } });
  view()[leaf].onClick();
  assert.equal(inserted, "check");
  view()["mode-library-search"].onChange({ target: { value: "" } });
  assert.equal(view()[nested]["aria-expanded"], false);
  view()["mode-library-expand"].onClick();
  assert.ok(view()[leaf]);
  view()["mode-library-collapse"].onClick();
  assert.equal(view()[nested], undefined);
});

test("the composer reads accessibility edits, line breaks and mention tokens before sending", async () => {
  class Element { dataset = {}; }
  class Break extends Element {}
  const { ComposerInput } = await loadHelper("../components/Agent/ComposerInput", {
    react: {
      forwardRef: render => render,
      useRef: current => ({ current }),
      useImperativeHandle: (ref, create) => { ref.current = create(); },
      useLayoutEffect: () => {},
    },
    "react/jsx-runtime": { jsx: (_, props) => props, jsxs: (_, props) => props },
  }, { HTMLElement: Element, HTMLBRElement: Break, Node: { TEXT_NODE: 3 } }, ".tsx");
  const api = {};
  const view = ComposerInput({ id: "test", value: "Re" }, api);
  const input = view.children.find(child => child?.id === "test");
  const chip = new Element();
  chip.dataset.mentionToken = "notes.txt";
  input.ref.current = { childNodes: [
    { nodeType: 3, textContent: "Reply with OK only." }, new Break(), chip,
  ] };
  assert.equal(api.current.readValue(), "Reply with OK only.\n@notes.txt");
  input.ref.current.childNodes = [];
  assert.equal(api.current.readValue(), "");
});

test("Chat Mode resolves quoted filenames and only explicitly named library skills", async () => {
  const fences = await loadHelper("markdown-fences");
  const skills = ["review", "write"].map(name => ({
    name, id: name, folder: name, description: "", hasSkillFile: true, scope: "library",
  }));
  const { attachmentsForChatSend } = await loadHelper("ai-chat-mentions", {
    "./markdown-fences": fences,
    "./paths": { isAbsolutePath: path => path.startsWith("/") },
    "./agent-mentions": await loadHelper("agent-mentions", { "./markdown-fences": fences }),
    "./agent-slash": await loadHelper("agent-slash", {
      "./markdown-fences": fences, "./agent-work-modes": { WORK_MODES: [{}, { label: "mode" }] },
    }),
    "./stores/skills": {
      chatLibrary: async () => skills,
      invokedSkillsPrompt: async (project, selected) => {
        assert.equal(project, null);
        return selected.map(s => s.id).join(",");
      },
    },
  });
  const attachments = await attachmentsForChatSend(
    '@"image (1).png" @notes.txt @skill:review /write @chat:agent:name @../outside /plugin/repo:skill',
    "project", [{ path: "notes.txt", selection: null, folder: false }], true);
  assert.deepEqual(Array.from(attachments, a => a.path), ["notes.txt", "image (1).png", "skill:attached"]);
  assert.equal(attachments[2].selection, "review,write");
});

test("clipboard imports attach returned project names, including screenshots and Explorer files", async () => {
  const attached = [];
  const { importChatFiles } = await loadHelper("chat-mode-paste", {
    "./git-client": { chatModeRequest: async (folder, op) => {
      assert.equal(folder, "config");
      assert.equal(op.project, "original");
      if (op.kind === "pasteFiles") return ["report.txt"];
      assert.equal(op.name, "image.png");
      assert.equal(op.data, "iVBORw==");
      return "image (1).png";
    } },
  }, { FileReader: class {
    readAsDataURL() { this.result = "data:image/png;base64,iVBORw=="; this.onload(); }
  } });
  const paste = files => importChatFiles("config", "original", files, name => attached.push(name));
  await paste([{ name: "", type: "image/png", size: 4 }]);
  await paste([]);
  await assert.rejects(paste([{ name: "large", size: 21 * 1024 * 1024 }]), /20 MB/);
  assert.deepEqual(attached, ["image (1).png", "report.txt"]);
});

import { startupState, initialMode } from "./window-state.ts";

test("new windows inherit the mode but never the primary tabs or drafts", () => {
  assert.equal(initialMode("workspace-chat-42"), "chat");
  assert.equal(initialMode("workspace-agent-13"), "agent");
  assert.equal(initialMode("main"), "agent");
  const primary = restoreTabs([]);
  primary.tabs[0].draft = "private";
  const second = restoreTabs([], startupState(true, primary));
  assert.equal(second.tabs[0].draft, "");
  assert.equal(restoreTabs([], startupState(false, primary)).tabs[0].draft, "private");
  const history = { [UNFILED]: [{ id: "one", project: UNFILED, title: "Shared", updatedAt: 1 }] };
  assert.equal(chatRows(second, history)[UNFILED][0].title, "Shared");
});
