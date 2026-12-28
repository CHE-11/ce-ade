import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { visibleKnowledgeSettings } from "../components/KnowledgeMode/knowledge-settings.ts";
import { hiddenFileMatcher } from "./file-globs.ts";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const {
  closeKnowledgeRailSide,
  DEFAULT_VAULT_WORKSPACE,
  isKnowledgePanelView,
  knowledgeRailBands,
  moveKnowledgeRailItem,
  openKnowledgeRailPanel,
  parseVaultSettings,
  parseVaultWorkspace,
  serializeVaultFile,
  toggleKnowledgeRailPanel,
} = await import("./knowledge-vault.ts");
const { panes } = await import("./chat-panes.ts");
const { GRAPH_TAB, layoutPaths, openGraphInLayout, rewriteLayoutPaths, applyKnowledgeTabDrop, closeInLayout, closeTabsInLayout, keepLiveLayout, moveTabInLayout, openInLayout, splitLayout } = await import("./knowledge-layout.ts");
hooks.deregister();

test("knowledge settings search spans sections and clearing returns to the selected section", () => {
  const search = query => visibleKnowledgeSettings("files", query);
  const keys = query => search(query).flatMap(section => section.fields.map(field => field.key));
  assert.deepEqual(search("").map(section => section.id), ["files"]);
  assert.deepEqual(keys("  FONT   size "), ["fontSize", "editorFontSize"]);
  assert.deepEqual(keys("editor font"), ["editorFontSize"]);
  assert.deepEqual(keys("reading"), ["defaultView"]);
  assert.deepEqual(keys("external browser"), ["externalLinkTarget"]);
  assert.deepEqual(keys("modal"), ["externalLinkTarget"]);
  assert.deepEqual(keys("auto save delay"), ["autoSave", "autoSaveDelay"]);
  assert.deepEqual(keys("hidden files glob"), ["hiddenFileGlobs"]);
  assert.deepEqual(search("no such setting"), []);
  assert.deepEqual(search("   "), search(""));
});

test("vaults hide only the configured explorer paths by default and preserve overrides", () => {
  const settings = parseVaultSettings({ defaultView: "preview" });
  assert.equal(settings.hideHiddenFiles, true);
  assert.equal(settings.hiddenFileGlobs, ".trash\n.obsidian");
  const hidden = hiddenFileMatcher(settings.hiddenFileGlobs);
  const paths = [".trash", ".trash/a.md", ".obsidian", ".obsidian/plugins/p.json", "old\\.trash\\a.md", ".trashcan", "a.obsidian", ".notes", "a.md"];
  assert.deepEqual(paths.filter(path => !hidden(path)), [".trashcan", "a.obsidian", ".notes", "a.md"]);
  for (const hiddenFileGlobs of ["", "*.tmp\nnotes/**/draft?.md"]) {
    const custom = { ...settings, hiddenFileGlobs, hideHiddenFiles: false };
    assert.deepEqual(parseVaultSettings(JSON.parse(serializeVaultFile(custom))), custom);
  }
  assert.equal(hiddenFileMatcher(" \n "), undefined);
});

test("explorer globs match names at any depth and paths relative to the vault", () => {
  const hidden = hiddenFileMatcher(" *.tmp \r\nnotes/**/draft?.md\nprivate/**\n/root.md\nimages/*/cache");
  for (const path of ["a/b/X.TMP", "notes/draft1.md", "notes/a/b/draft2.md", "private", "private/a.md", "root.md", "images/a/cache/file"]) {
    assert.equal(hidden(path), true, path);
  }
  for (const path of [".trash", "notes/draft12.md", "x/notes/draft2.md", "x/private/a.md", "x/root.md", "images/a/b/cache"]) {
    assert.equal(hidden(path), false, path);
  }
});

test("external link choices persist independently of note pane settings", () => {
  assert.equal(parseVaultSettings({}).externalLinkTarget, "default");
  assert.equal(parseVaultSettings({ externalLinkTarget: "unknown" }).externalLinkTarget, "default");
  const field = visibleKnowledgeSettings("links", "")[0].fields.find(item => item.key === "externalLinkTarget");
  assert.deepEqual(field.options.map(option => option.value), ["default", "modal"]);
  for (const { value } of field.options) {
    const settings = parseVaultSettings({ externalLinkTarget: value, openLinksInNewPane: true });
    assert.equal(settings.externalLinkTarget, value);
    assert.equal(settings.openLinksInNewPane, true);
    assert.deepEqual(parseVaultSettings(JSON.parse(JSON.stringify(settings))), settings);
  }
});

test("Graph opens once, follows tab moves and stays out of file operations", () => {
  const tree = splitLayout({ kind: "pane", id: "left", tabs: ["A.md"], active: "A.md" }, "left", "right");
  const right = panes(tree)[1].id;
  const opened = openGraphInLayout(tree, right);
  assert.equal(opened.paneId, right);
  assert.deepEqual(panes(opened.layout)[1].tabs, ["A.md", GRAPH_TAB]);
  const moved = moveTabInLayout(opened.layout, GRAPH_TAB, right, "left");
  const again = openGraphInLayout(moved, right);
  assert.equal(again.paneId, "left");
  assert.equal(panes(again.layout).flatMap(p => p.tabs).filter(path => path === GRAPH_TAB).length, 1);
  assert.deepEqual(layoutPaths(again.layout), ["A.md"]);
  assert.equal(splitLayout(again.layout, "left", "down"), again.layout);
  const restored = keepLiveLayout(rewriteLayoutPaths(again.layout, path => "vault/" + path), ["vault/A.md"]);
  assert.equal(panes(restored)[0].active, GRAPH_TAB);
  assert.equal(panes(closeInLayout(restored, "left", GRAPH_TAB))[0].active, "vault/A.md");
});

test("saved graph panels reopen as a tab without changing the rail order", () => {
  assert.equal(isKnowledgePanelView("graph"), false);
  const saved = parseVaultWorkspace({ leftView: "graph", leftOpen: true });
  assert.equal(saved.leftOpen, false);
  assert.ok(saved.leftOrder.includes("graph"));
  assert.equal(panes(saved.layout)[0].active, GRAPH_TAB);
  assert.deepEqual(parseVaultWorkspace(saved).layout, saved.layout);
  assert.equal(panes(parseVaultWorkspace({ leftView: "graph", leftOpen: false }).layout)[0].tabs.length, 0);
  const right = parseVaultWorkspace({ rightPanelView: "graph", rightPanelOpen: true });
  assert.equal(right.rightPanelOpen, false);
  assert.equal(panes(right.layout)[0].active, GRAPH_TAB);
});

test("vault settings keep defaults for missing or unknown fields", () => {
  const settings = parseVaultSettings({ defaultView: "preview", extra: true });
  assert.equal(settings.defaultView, "preview");
  assert.equal("dailyNotesFolder" in parseVaultSettings({ dailyNotesFolder: "Journal" }), false);
  assert.equal(settings.createMissingNotes, true);
  assert.equal(settings.foldHeadings, true);
  assert.equal(parseVaultSettings({ defaultView: "live" }).defaultView, "live");
  assert.equal(parseVaultSettings({}).defaultView, "live");
  assert.equal(parseVaultSettings({ defaultView: "canvas" }).defaultView, "live");
  assert.equal(parseVaultWorkspace({ views: { pane: "canvas" } }).views.pane, "live");
  assert.equal(parseVaultSettings({ showFrontmatter: true, openLinksInNewPane: true }).showFrontmatter, true);
  assert.equal(parseVaultSettings({}).autoSave, "afterDelay");
  assert.equal(parseVaultSettings({}).autoSaveDelay, 1000);
  assert.equal(parseVaultSettings({ autoSave: "off" }).autoSave, "off");
  assert.equal(parseVaultSettings({ autoSave: "sometimes" }).autoSave, "afterDelay");
  assert.equal(parseVaultSettings({ autoSaveDelay: 50 }).autoSaveDelay, 200);
  assert.equal(parseVaultSettings({ autoSaveDelay: 999999 }).autoSaveDelay, 60000);
  assert.equal(parseVaultSettings({ fontSize: 4 }).fontSize, 10);
  assert.equal(parseVaultSettings({ editorFontSize: 40 }).editorFontSize, 32);
  assert.equal(parseVaultSettings({}).templatesFolder, "Templates");
  assert.equal(parseVaultSettings({}).trashFolder, ".ce-ade-vault/trash");
  assert.equal(parseVaultSettings({}).hoverPreview, true);
  assert.equal(parseVaultSettings({}).recoveryLimit, 20);
  assert.equal(parseVaultSettings({ recoveryLimit: 0 }).recoveryLimit, 1);
  const workspace = parseVaultWorkspace({ sidebar: 12, leftView: "tags" });
  assert.equal(workspace.sidebar, 164);
  assert.equal(workspace.leftView, "tags");
  assert.equal(parseVaultWorkspace({ leftView: "bases", rightView: "history" }).leftView, "bases");
  assert.equal(parseVaultWorkspace({ leftView: "bases", rightView: "history" }).rightView, "history");
  assert.equal(parseVaultWorkspace({ leftView: "canvas" }).leftView, "files");
  assert.equal(parseVaultWorkspace({}).chatOpen, true);
  assert.equal(parseVaultWorkspace({}).chatWidth, 340);
  assert.equal(parseVaultWorkspace({ chatWidth: 12 }).chatWidth, 260);
  assert.equal(parseVaultWorkspace({ chatOpen: false, chatAgent: "claude", chatModel: "sonnet" }).chatAgent, "claude");
  assert.equal(parseVaultWorkspace({ chatOpen: false }).chatOpen, false);
});

test("split panes keep the same note in two views and collapse when closed", () => {
  const opened = openInLayout({ kind: "pane", id: "knowledge-pane", tabs: [], active: "" }, "knowledge-pane", "A.md");
  const split = splitLayout(opened, "knowledge-pane", "right");
  assert.equal(split.kind, "split");
  if (split.kind !== "split") return;
  assert.deepEqual(split.first.kind === "pane" ? split.first.tabs : [], ["A.md"]);
  assert.deepEqual(split.second.kind === "pane" ? split.second.tabs : [], ["A.md"]);
  const closed = closeInLayout(split, split.second.kind === "pane" ? split.second.id : "", "A.md");
  assert.equal(closed.kind, "pane");
});

test("restored layouts drop notes that are no longer on disk", () => {
  const layout = { kind: "pane", id: "knowledge-pane", tabs: ["A.md", "B.md"], active: "B.md" };
  const kept = keepLiveLayout(layout, ["A.md"]);
  assert.equal(kept.kind, "pane");
  if (kept.kind !== "pane") return;
  assert.deepEqual(kept.tabs, ["A.md"]);
  assert.equal(kept.active, "A.md");
});

test("tab drag reorders a pane and can split without closing the same note elsewhere", () => {
  const opened = openInLayout(openInLayout({ kind: "pane", id: "knowledge-pane", tabs: [], active: "" }, "knowledge-pane", "A.md"), "knowledge-pane", "B.md");
  const reordered = moveTabInLayout(opened, "B.md", "knowledge-pane", "knowledge-pane", undefined, 0);
  assert.equal(reordered.kind, "pane");
  if (reordered.kind !== "pane") return;
  assert.deepEqual(reordered.tabs, ["B.md", "A.md"]);
  const split = splitLayout(reordered, "knowledge-pane", "right");
  assert.equal(split.kind, "split");
  if (split.kind !== "split" || split.first.kind !== "pane" || split.second.kind !== "pane") return;
  const moved = applyKnowledgeTabDrop(split, {
    path: "A.md",
    paneId: split.first.id,
    targetPaneId: split.first.id,
    zone: "down",
    stripPaneId: null,
    dropIndex: null,
  });
  const movedPanes = panes(moved);
  assert.equal(movedPanes.length, 3);
  assert.deepEqual(movedPanes.find(pane => pane.id === split.first.id)?.tabs, ["B.md"]);
  assert.equal(movedPanes.some(pane => pane.tabs.length === 1 && pane.tabs[0] === "A.md"), true);
  assert.deepEqual(movedPanes.find(pane => pane.id === split.second.id)?.tabs, ["B.md"]);
  const closed = closeTabsInLayout(reordered, "knowledge-pane", ["A.md", "B.md"]);
  assert.equal(closed.kind, "pane");
  if (closed.kind !== "pane") return;
  assert.deepEqual(closed.tabs, []);
});

test("knowledge rail defaults place Trash and Recovery below Broken links and Orphans on the right", () => {
  const workspace = parseVaultWorkspace({});
  const leftBands = knowledgeRailBands(workspace.leftOrder, workspace.leftTopCount);
  const rightBands = knowledgeRailBands(workspace.rightOrder, workspace.rightTopCount);
  assert.deepEqual(rightBands.top, ["search", "chat"]);
  assert.deepEqual(rightBands.bottom, ["broken", "orphans", "trash", "recovery"]);
  assert.equal(workspace.leftOrder.includes("trash"), false);
  assert.equal(workspace.leftOrder.includes("recovery"), false);
  assert.equal(leftBands.top.includes("files"), true);
  assert.equal(leftBands.top.includes("broken"), false);
  assert.equal(leftBands.top.includes("orphans"), false);
  assert.equal(leftBands.top.includes("chat"), false);
  assert.deepEqual(leftBands.bottom, []);
  assert.equal(workspace.rightPanelOpen, true);
  assert.equal(workspace.rightPanelView, "chat");
  assert.equal(workspace.rightOpen, true);

  // Legacy workspace files without rail orders migrate cleanly.
  const legacy = parseVaultWorkspace({ chatOpen: false, chatWidth: 420, leftView: "orphans" });
  assert.equal(legacy.rightPanelOpen, false);
  assert.equal(legacy.rightPanelWidth, 420);
  assert.equal(legacy.leftView, "files");
  assert.deepEqual(knowledgeRailBands(legacy.rightOrder, legacy.rightTopCount).bottom, rightBands.bottom);
});

test("only the previous default layout moves Trash and Recovery on upgrade", () => {
  const previous = {
    railVersion: 2,
    leftOrder: ["files", "tags", "graph", "dataview", "bases", "trash", "recovery", "commands"],
    leftTopCount: 8,
    rightOrder: ["search", "chat", "broken", "orphans"],
    rightTopCount: 2,
  };
  const upgraded = parseVaultWorkspace(previous);
  assert.deepEqual(upgraded.leftOrder, DEFAULT_VAULT_WORKSPACE.leftOrder);
  assert.deepEqual(knowledgeRailBands(upgraded.rightOrder, upgraded.rightTopCount).bottom, ["broken", "orphans", "trash", "recovery"]);
  assert.deepEqual(parseVaultWorkspace(upgraded), upgraded);

  const custom = parseVaultWorkspace({ ...previous, leftTopCount: 5 });
  assert.deepEqual(knowledgeRailBands(custom.leftOrder, custom.leftTopCount).bottom, ["trash", "recovery", "commands"]);
  const movedBack = parseVaultWorkspace({ ...previous, railVersion: upgraded.railVersion });
  assert.deepEqual(movedBack.leftOrder, previous.leftOrder);
});

test("saved rails drop retired items and move Search to the right once", () => {
  const saved = parseVaultWorkspace({
    leftOrder: ["files", "search", "tasks", "tags", "newNote", "dailyNote", "commands", "graph"],
    leftTopCount: 7,
    leftView: "search",
    rightOrder: ["chat", "broken", "orphans"],
    rightTopCount: 1,
    rightPanelView: "chat",
  });
  const left = knowledgeRailBands(saved.leftOrder, saved.leftTopCount);
  assert.deepEqual(left.top.slice(0, 3), ["files", "tags", "commands"]);
  assert.deepEqual(left.bottom, ["graph"]);
  for (const item of ["tasks", "newNote", "dailyNote", "search"]) assert.equal(saved.leftOrder.includes(item), false);
  assert.deepEqual(knowledgeRailBands(saved.rightOrder, saved.rightTopCount), { top: ["search", "chat"], bottom: ["broken", "orphans", "trash", "recovery"] });
  assert.equal(saved.leftView, "files");
  assert.equal(saved.rightPanelView, "chat");
  assert.deepEqual(parseVaultWorkspace(saved), saved);

  // Moving Search back to the left is a choice, so the next load keeps it.
  const moved = { ...saved, leftOrder: ["search", ...saved.leftOrder], leftTopCount: saved.leftTopCount + 1, rightOrder: ["chat", "broken", "orphans"], rightTopCount: 1 };
  assert.equal(parseVaultWorkspace(moved).leftOrder[0], "search");
});

test("knowledge rail items reorder within a band and move across bands and sides", () => {
  let rails = {
    left: {
      open: true,
      active: "files",
      order: [...DEFAULT_VAULT_WORKSPACE.leftOrder],
      topCount: DEFAULT_VAULT_WORKSPACE.leftTopCount,
    },
    right: {
      open: true,
      active: "chat",
      order: [...DEFAULT_VAULT_WORKSPACE.rightOrder],
      topCount: DEFAULT_VAULT_WORKSPACE.rightTopCount,
    },
  };

  // Reorder within bottom right band.
  rails = moveKnowledgeRailItem(rails, "orphans", "right", 0, "bottom");
  assert.deepEqual(knowledgeRailBands(rails.right.order, rails.right.topCount).bottom, ["orphans", "broken", "trash", "recovery"]);

  // Move broken from bottom right to top left; opens broken on the left side.
  rails = moveKnowledgeRailItem(rails, "broken", "left", 1, "top");
  assert.equal(rails.left.open, true);
  assert.equal(rails.left.active, "broken");
  assert.equal(rails.left.order[1], "broken");
  assert.equal(rails.right.order.includes("broken"), false);

  // Search leaves the right rail without changing which panel is active there.
  rails = moveKnowledgeRailItem(rails, "search", "left", 0, "top");
  assert.equal(rails.right.active, "chat");

  // Move chat to bottom left. The first remaining right panel becomes active.
  rails = moveKnowledgeRailItem(rails, "chat", "left", 0, "bottom");
  assert.deepEqual(knowledgeRailBands(rails.left.order, rails.left.topCount).bottom, ["chat"]);
  assert.equal(rails.left.active, "chat");
  assert.equal(rails.right.active, "orphans");

  // Move last panel off right rail; right rail closes cleanly.
  rails = moveKnowledgeRailItem(rails, "trash", "left", 0, "bottom");
  rails = moveKnowledgeRailItem(rails, "recovery", "left", 0, "bottom");
  rails = moveKnowledgeRailItem(rails, "orphans", "left", 0, "bottom");
  assert.equal(rails.right.open, false);
  assert.equal(rails.right.active, null);

  // Moving an action item across rails does not open an empty panel.
  rails = moveKnowledgeRailItem(rails, "commands", "right", 0, "top");
  assert.equal(rails.right.open, false);
  assert.deepEqual(rails.right.order, ["commands"]);

  // Toggle, open, and close helpers operate on whichever side owns the panel.
  rails = toggleKnowledgeRailPanel(rails, "orphans");
  assert.equal(rails.left.open, false);
  rails = openKnowledgeRailPanel(rails, "chat");
  assert.equal(rails.left.open, true);
  assert.equal(rails.left.active, "chat");
  rails = closeKnowledgeRailSide(rails, "left");
  assert.equal(rails.left.open, false);
});
