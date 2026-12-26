import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { parseVaultSettings, parseVaultWorkspace } = await import("./knowledge-vault.ts");
const { panes } = await import("./chat-panes.ts");
const { applyKnowledgeTabDrop, closeInLayout, closeTabsInLayout, keepLiveLayout, moveTabInLayout, openInLayout, splitLayout } = await import("./knowledge-layout.ts");
hooks.deregister();

test("vault settings keep defaults for missing or unknown fields", () => {
  const settings = parseVaultSettings({ defaultView: "preview", extra: true });
  assert.equal(settings.defaultView, "preview");
  assert.equal(settings.dailyNotesFolder, "Daily");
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
  const workspace = parseVaultWorkspace({ sidebar: 12, leftView: "search" });
  assert.equal(workspace.sidebar, 164);
  assert.equal(workspace.leftView, "search");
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
