import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const state = "data:text/javascript," + encodeURIComponent(`
  const saved = new Map();
  export const readState = (name, fallback) => saved.get(name) ?? fallback;
  export const writeState = (name, value) => saved.set(name, structuredClone(value));
  export const flushWorkspaceState = async () => {};
`);
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "../sidekick-navigation") return next(name + ".ts", context);
    if (name === "../workspace-state") return { shortCircuit: true, url: state };
    return next(name, context);
  },
});
const { writeState } = await import(state);
const { isEditorTool, isToolId, railBandItems, savedLayout, useLayout } = await import("./layout.ts");
hooks.deregister();

test("Modes is a rail window launcher, not a dockable panel or editor tab", () => {
  assert.equal(isToolId("modes"), false);
  assert.equal(isEditorTool("modes"), false);
  const fresh = savedLayout();
  assert.equal(fresh.right.order.includes("modes"), false);
  assert.equal(fresh.left.order.includes("modes"), false);
  assert.deepEqual(fresh.modesDock, { side: "right", band: "top", index: fresh.right.topCount });
  const rightTop = railBandItems(fresh, "right", "top");
  assert.equal(rightTop[rightTop.length - 1], "modes");
});

test("legacy saved layouts migrate modes from side order to modesDock without stranding active panel", () => {
  writeState("layout", {
    left: { order: ["projects", "modes", "explorer"], topCount: 3, active: "modes", open: true },
    right: { order: ["skills", "models"], topCount: 2, active: "skills", open: false },
  });
  const migrated = savedLayout();
  assert.equal(isEditorTool("runaway"),true);
  assert.equal(migrated.right.order.filter(id=>id==="runaway").length,1);
  assert.equal(migrated.right.active,"skills");
  assert.deepEqual(migrated.right.order.slice(0,2),["skills","models"]);
  assert.equal(migrated.left.order.includes("modes"), false);
  assert.equal(migrated.left.active, "projects");
  assert.deepEqual(migrated.modesDock, { side: "left", band: "top", index: 1 });
  assert.deepEqual(railBandItems(migrated, "left", "top").slice(0, 3), ["projects", "modes", "explorer"]);
});

test("Chat joins the right rail once and opens separately from Agent History", () => {
  writeState("layout", { right: { order: ["history", "skills"], active: "history", open: true } });
  const initial = savedLayout();
  assert.equal(initial.right.order.filter(id => id === "chat").length, 1);
  assert.ok(railBandItems(initial, "right", "top").includes("chat"));
  assert.equal(initial.right.active, "history");
  useLayout.setState(initial);
  useLayout.getState().toggleTool("chat");
  assert.equal(useLayout.getState().right.active, "chat");
  assert.equal(useLayout.getState().right.open, true);
});

test("moving modes across rails updates modesDock without opening a side panel", () => {
  writeState("layout", null);
  useLayout.setState({ ...savedLayout(), left: { ...savedLayout().left, open: false }, right: { ...savedLayout().right, open: false } });
  useLayout.getState().moveTool("modes", "left", 0, "bottom");
  const moved = useLayout.getState();
  assert.deepEqual(moved.modesDock, { side: "left", band: "bottom", index: 0 });
  assert.equal(moved.left.open, false);
  assert.equal(moved.right.open, false);
  assert.equal(railBandItems(moved, "left", "bottom")[0], "modes");
});

test("saved layouts skip Spaces and select a remaining panel", () => {
  assert.equal(isEditorTool("spaces"), false);
  writeState("layout", {
    left: { order: ["explorer", "spaces", "projects"], topCount: 2, active: "spaces", open: true },
  });
  const { left } = savedLayout();
  assert.equal(left.order.includes("spaces"), false);
  assert.equal(left.active, "explorer");
  assert.equal(left.open, true);
  assert.equal(left.order[left.topCount], "projects");
  writeState("layout", null);
});

test("Dashboard defaults to top left center, preserves existing center docks once, and moves without opening a side panel", () => {
  assert.equal(isToolId("dashboard"), false);
  assert.equal(isEditorTool("dashboard"), false);
  writeState("layout", null);
  const fresh = savedLayout();
  assert.deepEqual(fresh.dashboardDock, { side: "left", band: "center", index: 0 });
  assert.deepEqual(railBandItems(fresh, "left", "center"), ["dashboard"]);
  assert.equal(railBandItems(fresh, "left", "top").includes("dashboard"), false);

  writeState("layout", {
    left: { order: ["explorer", "projects"], topCount: 1, centerCount: 1, active: "explorer", open: true },
    settingsDock: { side: "left", band: "center", index: 0 },
  });
  const migrated = savedLayout();
  const center = railBandItems(migrated, "left", "center");
  assert.deepEqual(center, ["dashboard", "settings", "projects"]);
  writeState("layout", migrated);
  assert.deepEqual(railBandItems(savedLayout(), "left", "center"), center);

  useLayout.setState({ ...fresh, left: { ...fresh.left, open: false }, right: { ...fresh.right, open: false } });
  useLayout.getState().moveTool("dashboard", "right", 0, "top");
  const moved = useLayout.getState();
  assert.equal(moved.left.open, false);
  assert.equal(moved.right.open, false);
  assert.equal(railBandItems(moved, "right", "top")[0], "dashboard");
  assert.equal(railBandItems(moved, "left", "center").includes("dashboard"), false);
  assert.deepEqual(savedLayout().dashboardDock, { side: "right", band: "top", index: 0 });
});

test("the fixed Labels switch keeps its value and ignores legacy placement and hiding", () => {
  writeState("railLabels", true);
  writeState("railPreferences", { actions: ["help", "labels", "settings", "shortcuts"], hidden: ["labels", "help"] });
  useLayout.getState().hydrate();
  assert.equal(useLayout.getState().railLabels, true);
  assert.deepEqual(useLayout.getState().railPreferences, {
    actions: [],
    hidden: ["help"],
  });
});

test("Shortcuts, Docs, and Settings default to the left bottom rail, respect legacy order, and move independently", () => {
  writeState("layout", null);
  writeState("railPreferences", {});
  const fresh = savedLayout();
  assert.equal(isToolId("shortcuts"), false);
  assert.equal(isToolId("help"), false);
  assert.equal(isToolId("settings"), false);
  assert.equal(isEditorTool("shortcuts"), false);
  assert.equal(isEditorTool("help"), false);
  assert.equal(isEditorTool("settings"), false);
  assert.deepEqual(railBandItems(fresh, "left", "bottom"), ["connect", "shortcuts", "help", "settings"]);

  writeState("railPreferences", { actions: ["help", "settings", "shortcuts"], hidden: [] });
  const migrated = savedLayout();
  assert.deepEqual(railBandItems(migrated, "left", "bottom"), ["connect", "help", "settings", "shortcuts"]);

  useLayout.setState({ ...fresh, left: { ...fresh.left, open: false }, right: { ...fresh.right, open: false } });
  useLayout.getState().moveTool("help", "right", 0, "top");
  useLayout.getState().moveTool("shortcuts", "left", 0, "top");
  useLayout.getState().moveTool("settings", "right", 0, "bottom");
  const moved = useLayout.getState();
  assert.deepEqual(moved.helpDock, { side: "right", band: "top", index: 0 });
  assert.deepEqual(moved.shortcutsDock, { side: "left", band: "top", index: 0 });
  assert.deepEqual(moved.settingsDock, { side: "right", band: "bottom", index: 0 });
  assert.equal(railBandItems(moved, "right", "top")[0], "help");
  assert.equal(railBandItems(moved, "left", "top")[0], "shortcuts");
  assert.equal(railBandItems(moved, "right", "bottom")[0], "settings");
  assert.deepEqual(railBandItems(moved, "left", "bottom"), ["connect"]);
  assert.equal(moved.left.open, false);
  assert.equal(moved.right.open, false);
  assert.deepEqual(savedLayout().helpDock, moved.helpDock);
  assert.deepEqual(savedLayout().shortcutsDock, moved.shortcutsDock);
  assert.deepEqual(savedLayout().settingsDock, moved.settingsDock);
});

test("Source Control is a rail launcher that migrates legacy side order and moves without opening a side panel", () => {
  assert.equal(isToolId("scm"), false);
  assert.equal(isEditorTool("scm"), false);
  writeState("layout", null);
  const fresh = savedLayout();
  assert.equal(fresh.left.order.includes("scm"), false);
  assert.equal(fresh.right.order.includes("scm"), false);
  assert.deepEqual(fresh.scmDock, { side: "left", band: "top", index: 4 });
  assert.equal(railBandItems(fresh, "left", "top")[4], "scm");

  writeState("layout", {
    left: { order: ["projects", "scm", "explorer"], topCount: 3, active: "scm", open: true },
    right: { order: ["skills"], topCount: 1, active: "skills", open: false },
  });
  const migrated = savedLayout();
  assert.equal(migrated.left.order.includes("scm"), false);
  assert.equal(migrated.left.active, "projects");
  assert.deepEqual(migrated.scmDock, { side: "left", band: "top", index: 1 });
  assert.deepEqual(railBandItems(migrated, "left", "top").slice(0, 3), ["projects", "scm", "explorer"]);

  useLayout.setState({ ...fresh, left: { ...fresh.left, open: false }, right: { ...fresh.right, open: false } });
  useLayout.getState().moveTool("scm", "right", 0, "bottom");
  const moved = useLayout.getState();
  assert.deepEqual(moved.scmDock, { side: "right", band: "bottom", index: 0 });
  assert.equal(moved.left.open, false);
  assert.equal(moved.right.open, false);
  assert.equal(railBandItems(moved, "right", "bottom")[0], "scm");
});

test("tools and launchers can be placed in the vertically centered rail band and survive reload", () => {
  writeState("layout", null);
  writeState("railPreferences", {});
  const fresh = savedLayout();
  assert.deepEqual(railBandItems(fresh, "left", "center"), ["dashboard"]);
  assert.deepEqual(railBandItems(fresh, "right", "center"), []);
  assert.equal(fresh.left.centerCount, 0);
  assert.equal(fresh.right.centerCount, 0);

  useLayout.setState({ ...fresh, left: { ...fresh.left, open: false }, right: { ...fresh.right, open: false } });
  useLayout.getState().moveTool("search", "left", 1, "center");
  useLayout.getState().moveTool("settings", "left", 2, "center");
  useLayout.getState().moveTool("help", "right", 0, "center");
  const moved = useLayout.getState();
  assert.equal(moved.left.centerCount, 1);
  assert.deepEqual(railBandItems(moved, "left", "center"), ["dashboard", "search", "settings"]);
  assert.deepEqual(railBandItems(moved, "right", "center"), ["help"]);
  assert.equal(railBandItems(moved, "left", "top").includes("search"), false);
  assert.equal(railBandItems(moved, "left", "bottom").includes("settings"), false);

  const reloaded = savedLayout();
  assert.equal(reloaded.left.centerCount, 1);
  assert.deepEqual(railBandItems(reloaded, "left", "center"), ["dashboard", "search", "settings"]);
  assert.deepEqual(railBandItems(reloaded, "right", "center"), ["help"]);

  useLayout.getState().moveToBottom("search");
  const afterBottom = useLayout.getState();
  assert.equal(afterBottom.left.centerCount, 0);
  assert.deepEqual(railBandItems(afterBottom, "left", "center"), ["dashboard", "settings"]);
  assert.deepEqual(afterBottom.dashboardDock, { side: "left", band: "center", index: 0 });
  assert.deepEqual(afterBottom.settingsDock, { side: "left", band: "center", index: 1 });
});
