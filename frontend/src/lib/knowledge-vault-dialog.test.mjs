import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createContext, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const libraries = {};
for (const name of ["knowledge-vault", "knowledge-layout", "knowledge-shortcuts", "commands", "knowledge-recent", "knowledge-nav", "paths", "tree", "cn"]) {
  libraries["@/lib/" + name] = await import("./" + name + ".ts");
}
hooks.deregister();

async function component(name, mocks = {}, exportName = name, globals = {}) {
  const source = await readFile(new URL("../components/KnowledgeMode/" + name + ".tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + "\nexport { " + exportName + " as TestedComponent };", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    ...globals,
    exports,
    require: id => mocks[id] ?? libraries[id] ?? (id.startsWith(".") || id.startsWith("@") ? {} : require(id)),
  });
  return exports.TestedComponent;
}

test("Knowledge previews require Ctrl and track the cursor even when Ctrl is pressed after entry", async () => {
  const window = new EventTarget();
  const element = Object.assign(new EventTarget(), { isConnected: true });
  let cursor, cleanup, dismissed = false;
  const Preview = await component("KnowledgeHoverPreview", {
    react: {
      useState: () => [null, value => { cursor = value; }],
      useLayoutEffect: effect => { cleanup = effect(); },
      useMemo: read => read(),
    },
  }, "KnowledgeHoverPreview", { window, AbortController });
  const target = { item: "topic", element, x: 20, y: 30, modified: false };
  const render = () => Preview({ target, notes: [], onDismiss: () => { dismissed = true; } });
  const send = (type, fields) => window.dispatchEvent(Object.assign(new Event(type), fields));
  render();
  assert.equal(cursor, null);
  send("mousemove", { clientX: 40, clientY: 50, ctrlKey: false });
  assert.equal(cursor, null);
  send("keydown", { ctrlKey: true });
  assert.deepEqual({ ...cursor }, { x: 40, y: 50 });
  send("mousemove", { clientX: 60, clientY: 70, ctrlKey: true });
  assert.deepEqual({ ...cursor }, { x: 60, y: 70 });
  send("keyup", { ctrlKey: false });
  assert.equal(cursor, null);
  element.dispatchEvent(new Event("mouseleave"));
  assert.ok(dismissed);
  send("keydown", { ctrlKey: true });
  assert.equal(cursor, null);
  cleanup();
  target.modified = true;
  render();
  assert.deepEqual({ ...cursor }, { x: 20, y: 30 });
  cleanup();
});

test("Knowledge links and tags navigate only on click and forward new-tab intent", async () => {
  const note = { path: "Note.md" };
  const opened = [], hovered = [];
  const context = {
    id: "test", notes: [note], hoverPreview: true,
    onHover: item => hovered.push(item),
    onOpenUrl: (...args) => opened.push(args),
    onOpenTag: (...args) => opened.push(args),
  };
  const components = await component("KnowledgeMarkdown", {
    react: { createContext, useContext: () => context },
    "@/lib/knowledge-wiki": { resolveNoteLink: () => ({ kind: "note", path: note.path }) },
  }, "components");
  const link = components.a({ href: "Note.md" });
  const tag = components.span({ node: { properties: { dataWikiTag: "topic" } } });
  for (const item of [link, tag]) item.props.onMouseEnter({ ctrlKey: true });
  assert.deepEqual(hovered, [note, "topic"]);
  assert.deepEqual(opened, []);
  for (const item of [link, tag]) {
    for (const ctrlKey of [false, true]) item.props.onClick({ ctrlKey, metaKey: false, preventDefault() {} });
  }
  assert.deepEqual(opened, [["Note.md", false], ["Note.md", true], ["topic", false], ["topic", true]]);
});

test("Knowledge chat uses compact provider, thinking and access menus and locks them while running", async () => {
  const Controls = await component("KnowledgeChatControls", {
    "@/lib/agent-models": await import("./agent-models.ts"),
    "../Agent/AgentBrandIcon": { hasAgentBrand: () => true, AgentBrandIcon: ({ id }) => createElement("svg", { id }) },
    "../ThinkingLevelIcon": { ThinkingLevelIcon: () => null, thinkingLevelColor: () => "" },
    "../Settings/ModelCombobox": { ModelCombobox: () => null },
  });
  const props = {
    agents: ["codex"], labelOf: () => "Codex", agent: "codex", access: "read-project-strict",
    offered: ["low", "high"], saved: "low", override: null, running: false,
  };
  const render = changes => renderToStaticMarkup(createElement(Controls, { ...props, ...changes }));
  const html = render({});
  assert.doesNotMatch(html, /<select/);
  assert.equal(html.match(/aria-haspopup="menu"/g)?.length, 3);
  assert.match(html, /aria-label="Provider, Codex"/);
  assert.match(html, /aria-label="Thinking level, Low"/);
  assert.match(html, /aria-label="Mode, Read"/);
  assert.match(render({ override: "high" }), /aria-label="Thinking level, High"/);
  assert.equal(render({ running: true }).match(/disabled=""/g)?.length, 3);
});

test("Knowledge turns send the displayed thinking level and respect the selected model's limits", async () => {
  let send, controls, request;
  const chat = { items: [], permissions: [], questions: [] };
  const settings = { agents: { defaultAgent: "codex", thinking: { codex: "low" }, modelThinking: { codex: { demo: "high" } } } };
  const advertised = [{ agent: "codex", session: "ce-ade-models", models: [{ id: "demo", efforts: ["low", "high"] }] }];
  const Panel = await component("KnowledgeChatPanel", {
    "@/lib/agent-models": await import("./agent-models.ts"),
    "@/lib/stores/settings": { useSettings: select => select(settings), currentAgentPermissions: async () => ({}) },
    "@/lib/stores/agent-catalog": { useAgentCatalog: select => select({ advertised }) },
    "@/lib/stores/knowledge-ai": {
      knowledgeKey: () => "chat", useKnowledgeAi: select => select({ chats: { chat } }),
      sendKnowledgeTurn: (_, turn) => request = turn.prepare(),
      setKnowledgeThinking: (_, model, level) => { chat.thinking = level ? { model, level } : undefined; },
    },
    "@/lib/knowledge-index": { tagIndex: () => [] },
    "@/lib/knowledge-wiki": { aliasIndex: () => ({}), wikiResolver: () => () => null },
    "@/lib/knowledge-context": { mentionedTags: () => [] },
    "@/lib/knowledge-mentions": { mentionedKnowledgeSkills: () => [], mentionedKnowledgePaths: () => [] },
    "@/lib/knowledge-agent": { composeKnowledgePrompt: () => "test", knowledgeRulePaths: () => [] },
    "../Agent/useChatProviders": { useChatProviders: () => ({ agents: ["codex"], labelOf: () => "Codex" }) },
    "../Agent/useAgentComposerModels": { useAgentComposerModels: () => ({ catalog: [], resolve: model => model }) },
    "./useKnowledgeSelection": { useKnowledgeSelection: () => null },
    "./KnowledgeComposer": { KnowledgeComposer: props => { send = props.onSend; controls = props.children.props; return null; } },
  });
  async function turn() {
    renderToStaticMarkup(createElement(Panel, {
      root: "/vault", notes: [], notePath: null, agent: "codex", model: "demo", session: "chat",
      onBeforeSend: async () => {}, onModel: () => {},
    }));
    send("hello");
    return request;
  }
  assert.equal((await turn()).thinking, "high");
  controls.onThinking("low");
  assert.equal((await turn()).thinking, "low");
  controls.onModel("other");
  assert.equal((await turn()).thinking, "high");
  chat.thinking = { model: "demo", level: "max" };
  assert.equal((await turn()).thinking, "high");
  advertised[0].models[0].efforts = [];
  assert.equal((await turn()).thinking, null);
});

test("Knowledge search marks repeated matches and keeps the first visible in long snippets", async () => {
  const highlight = await component("KnowledgeSearchFields", {}, "highlightedText");
  const text = "A long prefix 😀" + "x".repeat(15) + "Te <te>";
  const first = text.indexOf("Te");
  const html = renderToStaticMarkup(highlight("snippet", text, [[first, first + 2], [first + 4, first + 6]], true));
  assert.ok(html.startsWith("…😀" + "x".repeat(15)), html);
  assert.match(html, /<mark [^>]*>Te<\/mark> &lt;<mark [^>]*>te<\/mark>&gt;/);
  assert.equal(renderToStaticMarkup(highlight("title", "Unchanged", [])), "Unchanged");
});

test("Live Preview and Reading use the note font size at the current app zoom", async () => {
  const zoom = await import("./zoom.ts");
  let percent = 100;
  const KnowledgePreview = await component("KnowledgePreview", {
    "@/lib/zoom": { ...zoom, useZoomLevel: () => percent },
    "@/lib/knowledge-wiki": { slashPath: path => path, aliasIndex: () => new Map() },
    "./knowledge-settings": await import("../components/KnowledgeMode/knowledge-settings.ts"),
    "./VaultFiles": { VaultFiles: createContext({ paths: [] }) },
    "./KnowledgeLinkDialog": { OpenKnowledgeLink: createContext(null) },
    "../Editor/MarkdownSection": { MarkdownFolds: createContext(null) },
    "./KnowledgeLivePreview": { KnowledgeLivePreview: () => "live block" },
    "./KnowledgeMarkdown": { KnowledgeMarkdown: () => "reading block" },
  });
  for (const live of [true, false]) {
    for (const [fontSize, level, expected] of [[14, 100, 14], [20, 100, 20], [20, 120, 24]]) {
      percent = level;
      const settings = libraries["@/lib/knowledge-vault"].parseVaultSettings({ fontSize, editorFontSize: 11 });
      const html = renderToStaticMarkup(createElement(KnowledgePreview, {
        id: "preview", path: "note.md", notes: [], text: "Hello", live, settings, fontSize, onChange() {},
      }));
      assert.ok(html.includes(live ? "live block" : "reading block"));
      assert.ok(html.includes("font-size:" + expected + "px"), html);
    }
  }
});

test("knowledge settings show the current vault name, full path and open action together", async () => {
  const KnowledgeSettingsDialog = await component("KnowledgeSettingsDialog", {
    "../Dialogs/Dialog": { Dialog: ({ children }) => children },
    "@/lib/appearance": { THEMES: [], readAppearance: () => ({}) },
    "./knowledge-settings": await import("../components/KnowledgeMode/knowledge-settings.ts"),
  });
  for (const vaultPath of ["C:\\Notes\\Field Notes", "/home/me/" + "a".repeat(100) + "/Field Notes"]) {
    const html = renderToStaticMarkup(createElement(KnowledgeSettingsDialog, { open: true, vaultPath }));
    assert.match(html, /id="knowledge-settings-vault-name"[^>]*>Field Notes</);
    assert.ok(html.includes(">" + vaultPath + "</p>"));
    assert.match(html, /id="knowledge-open-vault"/);
    assert.match(html, /id="knowledge-settings-tab-shortcuts"/);
  }
});

test("vault shortcuts support search, recording, conflict checks, clearing and reset", async () => {
  const find = await component("KnowledgeShortcuts", {}, "matchingShortcuts");
  let value = {};
  const rows = find("", value);
  assert.equal(find("delete file", value)[0].id, "delete-file");
  const hooks = [];
  let index;
  const Shortcuts = await component("KnowledgeShortcuts", {
    react: {
      useState(initial) {
        const i = index++;
        return [hooks[i] ?? initial, next => { hooks[i] = next; }];
      },
      useEffect() {},
    },
  });
  function control(id) {
    index = 0;
    function visit(node) {
      if (Array.isArray(node)) return node.map(visit).find(Boolean);
      if (node?.props?.id === "knowledge-shortcut-delete-file-" + id) return node.props;
      if (node?.props?.children) return visit(node.props.children);
    }
    return visit(Shortcuts({ value, items: rows, onChange: next => { value = next; } }));
  }
  function press(code, ctrlKey = false) {
    control("record").onKeyDown({ key: code, nativeEvent: { code, ctrlKey }, preventDefault() {}, stopPropagation() {} });
  }
  control("record").onClick();
  press("KeyN", true);
  assert.match(control("error").children, /New note/);
  press("Escape");
  assert.equal(value["delete-file"], undefined);
  control("record").onClick();
  press("F7");
  assert.equal(value["delete-file"], "F7");
  assert.equal(find("F7", value)[0].id, "delete-file");
  control("record").onClick();
  press("Backspace");
  assert.equal(value["delete-file"], "");
  control("reset").onClick();
  assert.equal(value["delete-file"], undefined);
});

test("Knowledge delete follows focus and leaves unrelated fields alone", () => {
  const { knowledgeShortcutAction } = libraries["@/lib/knowledge-shortcuts"];
  const body = { closest: () => null };
  body.ownerDocument = { body };
  const note = { ...body };
  const chat = { ...body };
  const tree = { ...body, closest: selector => selector === "[data-explorer-tree]" };
  const editor = { contains: node => node === note };
  const action = (target, overrides = {}) => knowledgeShortcutAction("Mod+D", overrides, target, editor);
  assert.equal(action(note), "delete-file");
  assert.equal(action(body), "delete-file");
  assert.equal(action(tree), "delete-selection");
  assert.equal(action(chat), undefined);
  assert.equal(action(tree, { "delete-file": "" }), undefined);
  assert.equal(knowledgeShortcutAction("F7", { "delete-file": "F7" }, tree, editor), "delete-selection");
});

test("Knowledge keys resolve per vault and preserve aliases until a command is rebound", () => {
  const { knowledgeCommand, knowledgeKey, knowledgeShortcutProblem } = libraries["@/lib/knowledge-shortcuts"];
  const { parseVaultSettings, serializeVaultFile } = libraries["@/lib/knowledge-vault"];
  const defaults = parseVaultSettings({}).shortcuts;
  for (const [code, action] of [["KeyD", "delete-file"], ["KeyN", "new-note"], ["KeyW", "close-tab"], ["KeyS", "save-note"],
    ["KeyO", "quick-switcher"], ["BracketLeft", "nav-back"], ["Tab", "next-tab"]]) {
    assert.equal(knowledgeCommand(knowledgeKey({ ctrlKey: true, code }), defaults), action);
  }
  assert.ok(knowledgeShortcutProblem("new-note", "D", defaults));
  assert.ok(knowledgeShortcutProblem("new-note", "Mod+O", defaults));
  const shortcuts = { "new-note": "Mod+W", "close-tab": "Mod+N", "delete-file": "", "quick-switcher": "F8" };
  const stored = parseVaultSettings(JSON.parse(serializeVaultFile(parseVaultSettings({ shortcuts }))));
  assert.deepEqual(stored.shortcuts, shortcuts);
  assert.equal(knowledgeCommand("Mod+W", stored.shortcuts), "new-note");
  assert.equal(knowledgeCommand("Mod+D", stored.shortcuts), undefined);
  assert.equal(knowledgeCommand("Mod+O", stored.shortcuts), undefined);
  assert.equal(knowledgeCommand("Mod+D", defaults), "delete-file");
  assert.deepEqual(parseVaultSettings({ shortcuts: { "new-note": "Mod+S", "delete-file": "D", "close-tab": 3 } }).shortcuts, {});
});

test("the Knowledge sidebar preview scales folder icons and compact rows with text and zoom", async () => {
  let percent = 100;
  const Preview = await component("KnowledgeSettingsDialog", {
    "@/lib/zoom": { ...await import("./zoom.ts"), useZoomLevel: () => percent },
    "@/lib/appearance": { THEMES: [] },
    "./knowledge-settings": await import("../components/KnowledgeMode/knowledge-settings.ts"),
  }, "AppearancePreview");
  for (const [sidebarFontSize, sidebarRowHeight, zoom, icon, row] of [
    [13, 22, 100, 14, 22], [10, 14, 100, 11, 14], [18, 14, 100, 19, 22], [10, 14, 150, 16.5, 21],
  ]) {
    percent = zoom;
    const settings = libraries["@/lib/knowledge-vault"].parseVaultSettings({ sidebarFontSize, sidebarRowHeight });
    const html = renderToStaticMarkup(createElement(Preview, { settings }));
    const folder = html.match(/<svg[^>]*id="knowledge-settings-preview-Projects-icon"[^>]*>/)?.[0];
    assert.ok(folder?.includes('width="' + icon + '"') && folder.includes('height="' + icon + '"'), html);
    const project = html.match(/<div id="knowledge-settings-preview-Projects"[^>]*>/)?.[0];
    assert.ok(project?.includes("height:" + row + "px"), html);
  }
});

test("Appearance shows a labeled full-width placeholder for each unset editor width", async () => {
  const config = await import("../components/KnowledgeMode/knowledge-settings.ts");
  const Row = await component("KnowledgeSettingsDialog", {
    "@/lib/appearance": { THEMES: [] },
    "./knowledge-settings": config,
  }, "SettingRow");
  const fields = config.visibleKnowledgeSettings("appearance", "max editor width")[0].fields;
  assert.equal(fields.length, 4);
  for (const field of fields) {
    const render = width => renderToStaticMarkup(createElement(Row, {
      field, settings: libraries["@/lib/knowledge-vault"].parseVaultSettings({ [field.key]: width }),
    }));
    const id = "knowledge-settings-" + field.id;
    const blank = render(null);
    assert.ok(blank.includes('for="' + id + '"') && blank.includes('<input id="' + id + '"'), blank);
    assert.match(blank, /placeholder="Full width"[^>]*value=""/);
    assert.match(render(900), /value="900"/);
  }
});

test("note actions insert Markdown blocks, offer vault components only in MDX, and respect trash settings", async () => {
  const state = [];
  const actions = new Map();
  const inserted = [];
  let index, loads = 0, deleted = 0;
  const Actions = await component("KnowledgeNoteActions", {
    react: {
      useRef: current => ({ current }),
      useEffect: effect => effect(),
      useState(initial) {
        const key = index++;
        return [state[key] ?? initial, next => { state[key] = next; }];
      },
    },
    "@/lib/knowledge-templates": await import("./knowledge-templates.ts"),
    "./VaultComponent": { listVaultComponents: async () => { loads++; return [{ name: "Card.tsx" }]; } },
    "../ContextMenu": {
      ContextMenu: ({ children }) => children, ContextMenuSeparator: () => null,
      ContextMenuItem: ({ label, onClick, disabled }) => { if (!disabled) actions.set(label, onClick); return null; },
    },
  });
  function render(path, useTrash = true) {
    index = 0;
    actions.clear();
    const tree = Actions({
      path, root: "/vault", paneId: "left", editable: true, useTrash,
      onInsert: text => inserted.push(text), onDelete: () => deleted++,
    });
    renderToStaticMarkup(tree);
    return tree.props.children[0].props;
  }
  const currentTarget = { getBoundingClientRect: () => ({ right: 100, bottom: 24 }) };
  render("A.md").onKeyDown({ key: "ArrowDown", preventDefault() {}, currentTarget });
  render("A.md");
  assert.ok(actions.has("Move to trash"));
  actions.get("Add component")();
  render("A.md");
  assert.equal(loads, 0);
  actions.get("Checklist")();
  assert.equal(render("A.md")["aria-expanded"], false);
  render("B.mdx").onClick({ currentTarget });
  render("B.mdx");
  actions.get("Add component")();
  render("B.mdx");
  await Promise.resolve();
  render("B.mdx");
  actions.get("Card")();
  assert.deepEqual(inserted, ["- [ ] Task", "<Card />"]);
  render("B.mdx").onClick({ currentTarget });
  render("B.mdx", false);
  actions.get("Delete note")();
  assert.equal(deleted, 1);
});

test("Split opens both views, then the active button and note menu flip them in place", async () => {
  const state = [];
  let index, view = "source";
  const react = {
    useLayoutEffect() {}, useRef: current => ({ current }),
    useState(initial) {
      const i = index++;
      const value = state[i] ?? initial;
      return [value, next => { state[i] = typeof next === "function" ? next(value) : next; }];
    },
  };
  const KnowledgeNoteActions = await component("KnowledgeNoteActions", {
    react, "@/lib/knowledge-templates": await import("./knowledge-templates.ts"),
  });
  const Editor = await component("KnowledgeModeEditor", {
    react, "./KnowledgeNoteActions": { KnowledgeNoteActions },
    "@/lib/media-types": { mediaInfo: () => null },
    "@/lib/knowledge-wiki": { isVaultNote: () => true },
  });
  const views = [];
  function render() {
    index = 0;
    const tree = Editor({
      paneId: "test", view, settings: {}, doc: { path: "a.md", file: { text: "" }, draft: "edit" },
      onView(next) { views.push(next); view = next; },
    });
    const controls = new Map();
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      if (node.type === KnowledgeNoteActions || node.type?.name === "EditorBody") return visit(node.type(node.props));
      if (node.props.id) controls.set(node.props.id, node.props);
      visit(node.props.children);
    }
    visit(tree);
    return {
      split: controls.get("knowledge-view-split-test"), body: controls.get("knowledge-editor-body-test"),
      divider: controls.get("knowledge-split-resize-test"), menu: controls.get("knowledge-note-actions-test"),
      flip: controls.get("knowledge-note-actions-test-flip"),
    };
  }
  const open = { currentTarget: { getBoundingClientRect: () => ({ right: 100, bottom: 24 }) } };
  render().menu.onClick(open);
  assert.equal(render().flip, undefined);
  render().menu.onClick(open);
  render().split.onClick();
  const normal = render();
  assert.equal(normal.split.title, "Flip sides");
  assert.equal(normal.divider.invert, false);
  normal.split.onClick();
  const swapped = render();
  assert.match(swapped.body.className, /order-first/);
  assert.equal(swapped.divider.invert, true);
  swapped.menu.onClick(open);
  assert.equal(render().flip.label, "Flip sides");
  render().flip.onClick();
  assert.equal(render().menu["aria-expanded"], false);
  assert.equal(render().body.className, normal.body.className);
  assert.deepEqual(views, ["split"]);
});

test("each Knowledge view centers its own width or fills the editor when cleared", async () => {
  const Editor = await component("KnowledgeModeEditor", {
    "./KnowledgeNoteActions": { KnowledgeNoteActions: await component("KnowledgeNoteActions", {
      "@/lib/knowledge-templates": await import("./knowledge-templates.ts"),
    }) },
    "../Splitter": { Splitter: await component("../Splitter", { "../lib/cn": libraries["@/lib/cn"] }, "Splitter") },
    "@/lib/media-types": { mediaInfo: () => null },
    "@/lib/knowledge-wiki": { isVaultNote: () => true },
    "@/lib/zoom": { useZoomLevel: () => 100 },
    "@/lib/stores/settings": { useSettings: () => ({}) },
    "./VaultFiles": { VaultFiles: createContext({ matches: [] }) },
    "../Editor/FileIcon": { FileIcon: () => null },
    "./KnowledgePreview": { KnowledgePreview: () => "note preview" },
  });
  const doc = { path: "/notes/example.md", file: { text: "" }, draft: "" };
  const settings = libraries["@/lib/knowledge-vault"].parseVaultSettings({
    showProperties: false, liveMaxWidth: 720, previewMaxWidth: 800, sourceMaxWidth: 960, splitMaxWidth: 1440,
  });
  for (const [view, width] of [["live", 45], ["preview", 50], ["source", 60], ["split", 90]]) {
    const render = options => renderToStaticMarkup(createElement(Editor, { doc, paneId: "test", view, settings: options, notes: [] }));
    const html = render(settings);
    const body = html.match(/<div id="knowledge-editor-body-test"[^>]*>/)?.[0];
    assert.match(html, /knowledge-view-split-test.*aria-label="Note actions"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"/);
    assert.ok(body?.includes("mx-auto") && body.includes("max-width:" + width + "rem"), html);
    const divider = html.match(/<div id="knowledge-split-resize-test"[^>]*>/)?.[0];
    assert.equal(!!divider, view === "split");
    if (divider) {
      assert.match(divider, /role="separator".*aria-orientation="vertical".*tabindex="0"/i);
      assert.ok(html.indexOf("knowledge-text-test") < html.indexOf(divider) && html.indexOf(divider) < html.indexOf("note preview"));
    }
    assert.doesNotMatch(render({ ...settings, [view + "MaxWidth"]: null }), /knowledge-editor-body-test"[^>]*max-width/);
  }
});

test("Knowledge document and graph tabs use their own font, height and width limit", async () => {
  const settings = { tabFontSize: 16, tabHeight: 48, tabMaxWidth: 256 };
  const Tabs = await component("KnowledgeModeEditor", {
    "@/lib/knowledge-tab-drag": { useKnowledgeStripDrop: () => null, useKnowledgeTabDragging: () => false },
  }, "KnowledgeModeTabs");
  const path = "/notes/A long title for a knowledge document.md";
  const paths = [path, libraries["@/lib/knowledge-layout"].GRAPH_TAB];
  const renderTabs = () => renderToStaticMarkup(createElement(Tabs, { settings, paneId: "test", paths, active: path, docs: [] }));
  const html = renderTabs();
  assert.match(html, /role="tablist"[^>]*height:3rem/);
  assert.equal(html.match(/font-size:1rem/g)?.length, 2);
  assert.equal(html.match(/max-width:16rem/g)?.length, 2);
  assert.ok(html.includes('title="' + path + '"'));
  assert.ok(html.includes('title="Graph"'));
  Object.assign(settings, { tabFontSize: 20, tabHeight: 28, tabMaxWidth: 96 });
  const compact = renderTabs();
  assert.match(compact, /role="tablist"[^>]*height:1.75rem/);
  assert.match(compact, /font-size:1.25rem/);
  assert.match(compact, /max-width:6rem/);
  assert.equal(compact.match(/data-knowledge-tab-close/g)?.length, 2);
});

test("Knowledge close shortcut targets the explicit tab selection before the active tab", async () => {
  let selected = [];
  const Tabs = await component("KnowledgeModeEditor", {
    react: {
      ...require("react"),
      useImperativeHandle: (ref, create) => { ref.current = create(); },
      useRef: current => ({ current }),
      useEffect() {},
      useState: initial => Array.isArray(initial)
        ? [selected, update => { selected = typeof update === "function" ? update(selected) : update; }]
        : [initial, () => {}],
    },
    "@/lib/knowledge-tab-drag": { useKnowledgeStripDrop: () => null },
  }, "KnowledgeModeTabs");
  const closeSelection = { current: null };
  const paths = ["A.md", "B.md", "C.md"];
  const closed = [];
  const render = () => Tabs({
    settings: {}, paths, active: paths[0], paneId: "test", docs: [], closeSelection,
    onClose: path => closed.push([path]), onCloseMany: targets => closed.push([...targets]),
  });
  const choose = (index, modifiers) => render().props.children[0][index].props.onChoose(paths[index], modifiers);
  const close = () => { render(); closeSelection.current(); };
  close();
  choose(2, { ctrlKey: true });
  close();
  choose(0, { ctrlKey: true });
  close();
  choose(2, { shiftKey: true });
  close();
  assert.deepEqual(closed, [["A.md"], ["A.md", "C.md"], ["C.md"], paths]);
});

test("the right rail renders each note panel with its own accessible toggle", async () => {
  const Rail = await component("KnowledgeActivityRail", {
    react: { ...require("react"), useSyncExternalStore: (_subscribe, snapshot) => snapshot() },
    "@/lib/stores/layout": { useLayout: select => select({ railLabels: true }) },
  });
  const { rightOrder: order, rightTopCount: topCount } = libraries["@/lib/knowledge-vault"].DEFAULT_VAULT_WORKSPACE;
  for (const label of ["Backlinks", "Outline", "Outgoing", "Properties", "Recovery"]) {
    const active = label.toLowerCase();
    const rails = { hidden: [], right: { order, topCount, open: true, active } };
    const html = renderToStaticMarkup(createElement(Rail, { side: "right", rails }));
    const buttons = html.match(/<button [^>]+>/g);
    const selected = buttons.filter(button => button.includes('aria-pressed="true"'));
    assert.equal(selected.length, 1);
    assert.ok(selected[0].includes('aria-label="' + label + '"'));
    assert.ok(selected[0].includes('aria-controls="knowledge-right-panel"'));
    assert.doesNotMatch(html, /knowledge-toggle-inspector|knowledge-right-history|aria-label="History"/);
  }
});

test("an empty Knowledge rail can restore icons on either side and keep the menu open", async () => {
  let menu = null;
  const Rail = await component("KnowledgeActivityRail", {
    react: {
      useRef: current => ({ current }), useEffect() {}, useSyncExternalStore: (_, snapshot) => snapshot(),
      useState: () => [menu, next => { menu = next; }],
    },
    "@/lib/stores/layout": { useLayout: select => select({ railLabels: false }) },
    "../ContextMenu": { ContextMenu: "div", ContextMenuItem: "button" },
  });
  const rails = {
    hidden: ["trash", "settings"],
    left: { order: ["files"], topCount: 1 },
    right: { order: ["trash"], topCount: 0 },
  };
  function renderRail() {
    return Rail({ side: "right", visible: true, rails, onToggleIcon(item) {
      rails.hidden = rails.hidden.includes(item) ? rails.hidden.filter(id => id !== item) : [...rails.hidden, item];
    } });
  }
  function find(id) {
    function visit(node) {
      if (Array.isArray(node)) return node.map(visit).find(Boolean);
      if (node?.props?.id === id) return node.props;
      if (node?.props?.children) return visit(node.props.children);
    }
    return visit(renderRail());
  }
  assert.equal(find("knowledge-toggle-trash"), undefined);
  renderRail().props.onContextMenu({ preventDefault() {}, clientX: 20, clientY: 50 });
  assert.equal(find("knowledge-rail-option-files")["aria-checked"], true);
  assert.equal(find("knowledge-rail-option-settings")["aria-checked"], false);
  const trash = find("knowledge-rail-option-trash");
  assert.equal(trash.role, "menuitemcheckbox");
  assert.equal(trash["aria-checked"], false);
  trash.onClick();
  assert.equal(find("knowledge-rail-option-trash")["aria-checked"], true);
  find("knowledge-toggle-trash").onContextMenu({ preventDefault() {} });
  assert.equal(find("knowledge-rail-menu-side-trash").label, "Move to left side");
  find("knowledge-rail-option-trash").onClick();
  assert.equal(find("knowledge-toggle-trash"), undefined);
  assert.equal(find("knowledge-rail-option-trash")["aria-checked"], false);
});

const KnowledgeVaultDialog = await component("KnowledgeVaultDialog");
let picker, picked;
const roots = [];
const created = [];
const KnowledgeMode = await component("KnowledgeMode", {
  "./useVault": { useVault: () => ({ notes: [] }) },
  "@/lib/zoom": { useZoomLevel: () => 100 },
  "./KnowledgeModeEditor": { knowledgeDirty: () => false },
  "@/lib/knowledge-completion": { wikiFiles: () => [] },
  "@tauri-apps/plugin-dialog": { open: async () => picked },
  "@/lib/workbench-client": {
    createFolder: async (parent, name) => {
      if (name === "Taken") throw new Error("Already exists");
      created.push([parent, name]);
    },
  },
  "./KnowledgeVaultDialog": {
    KnowledgeVaultDialog(props) {
      picker = props;
      return KnowledgeVaultDialog(props);
    },
  },
});

function render(props) {
  return renderToStaticMarkup(createElement(KnowledgeMode, { visible: true, onRootChange: root => roots.push(root), ...props }));
}

test("the vault picker stays inside the workspace so the mode buttons remain accessible", () => {
  assert.equal(render({ visible: false }), "");
  const html = render();
  assert.match(html, /^<main .*aria-labelledby="knowledge-vault-title"/);
  assert.doesNotMatch(html, /<dialog|aria-modal/);
  assert.match(html, /Select a vault/);
  assert.match(html, /Open vault/);
  assert.match(html, /Create vault/);
  assert.doesNotMatch(html, /knowledge-mode|knowledge-left-rail|Close|Cancel/);
  const opening = render({ root: "/notes" });
  assert.match(opening, /Opening vault/);
  assert.doesNotMatch(opening, /<button|knowledge-mode/);
});

test("canceling the picker and failed creation keep the root unset, then creation opens the new folder", async () => {
  render();
  picked = null;
  await picker.onOpen();
  await picker.onOpen("Drafts");
  picked = "/notes";
  await picker.onOpen("Taken");
  assert.deepEqual(roots, []);
  await picker.onOpen("Drafts");
  await picker.onOpen();
  assert.deepEqual(created, [["/notes", "Drafts"]]);
  assert.deepEqual(roots, ["/notes/Drafts", "/notes"]);
});
