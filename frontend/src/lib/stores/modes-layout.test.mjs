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

test("removing the Dashboard launcher preserves other dock positions across reloads", () => {
  assert.equal(isToolId("dashboard"), false);
  writeState("layout", null);
  assert.equal(railBandItems(savedLayout(), "left", "top").includes("dashboard"), false);
  for (const index of [undefined, 0, 2, 4]) {
    writeState("layout", {
      left: { order: ["explorer", "projects"], topCount: 2, active: "explorer", open: true },
      dashboardDock: index === undefined ? undefined : { side: "left", band: "top", index },
      modesDock: { side: "left", band: "top", index: index === 0 ? 2 : 1 },
      bottomInRail: true,
      bottomDock: { side: "left", band: "top", index: index < 4 ? 4 : 3 },
    });
    const migrated = savedLayout();
    const top = railBandItems(migrated, "left", "top");
    assert.deepEqual(top.slice(0, 4), ["explorer", "modes", "projects", "bottom-panel"]);
    writeState("layout", migrated);
    assert.deepEqual(railBandItems(savedLayout(), "left", "top"), top);
  }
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
