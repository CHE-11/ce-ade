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
  assert.equal(migrated.left.order.includes("modes"), false);
  assert.equal(migrated.left.active, "projects");
  assert.deepEqual(migrated.modesDock, { side: "left", band: "top", index: 2 });
  assert.deepEqual(railBandItems(migrated, "left", "top").slice(0, 4), ["dashboard", "projects", "modes", "explorer"]);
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

test("Dashboard is first in the left rail and keeps the order of older layouts", () => {
  assert.equal(isToolId("dashboard"), false);
  writeState("layout", null);
  assert.equal(railBandItems(savedLayout(), "left", "top")[0], "dashboard");
  writeState("layout", {
    left: { order: ["explorer", "projects"], topCount: 2, active: "explorer", open: true },
    modesDock: { side: "left", band: "top", index: 1 },
    bottomInRail: true,
    bottomDock: { side: "left", band: "top", index: 3 },
  });
  const older = savedLayout();
  const top = railBandItems(older, "left", "top");
  assert.deepEqual(top.slice(0, 5), ["dashboard", "explorer", "modes", "projects", "bottom-panel"]);

  // Loading the upgraded layout again must not shift anything a second time.
  writeState("layout", older);
  assert.deepEqual(railBandItems(savedLayout(), "left", "top"), top);
});

test("moving Dashboard is saved, restored and leaves side panels closed", () => {
  writeState("layout", null);
  useLayout.setState({ ...savedLayout(), left: { ...savedLayout().left, open: false }, right: { ...savedLayout().right, open: false } });
  useLayout.getState().moveTool("dashboard", "right", 0, "top");
  const moved = useLayout.getState();
  assert.equal(moved.left.open, false);
  assert.equal(moved.right.open, false);
  assert.equal(railBandItems(moved, "right", "top")[0], "dashboard");
  assert.equal(railBandItems(moved, "left", "top").includes("dashboard"), false);
  assert.deepEqual(savedLayout().dashboardDock, { side: "right", band: "top", index: 0 });
});

test("the fixed Labels switch keeps its value and ignores legacy placement and hiding", () => {
  writeState("railLabels", true);
  writeState("railPreferences", { actions: ["help", "labels", "settings", "shortcuts"], hidden: ["labels", "help"] });
  useLayout.getState().hydrate();
  assert.equal(useLayout.getState().railLabels, true);
  assert.deepEqual(useLayout.getState().railPreferences, {
    actions: ["help", "settings", "shortcuts"],
    hidden: ["help"],
  });
});
