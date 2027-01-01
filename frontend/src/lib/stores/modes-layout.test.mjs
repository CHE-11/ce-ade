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

test("initial and fresh layouts group rail buttons by workflow", () => {
  for (const layout of [useLayout.getState(), savedLayout()]) {
    assert.deepEqual(railBandItems(layout, "left", "top"), ["dashboard", "projects", "explorer", "tasks"]);
    assert.deepEqual(railBandItems(layout, "left", "center"), ["scm", "pullRequests", "issues"]);
    assert.deepEqual(railBandItems(layout, "right", "top"), ["search"]);
    assert.deepEqual(railBandItems(layout, "right", "center"), ["history", "skills", "usage", "sidekick", "models", "modes", "runaway"]);
    assert.deepEqual(railBandItems(layout, "right", "bottom"), ["endpointer", "codeGraph", "logs"]);
  }
});

test("Modes is a rail window launcher, not a dockable panel or editor tab", () => {
  assert.equal(isToolId("modes"), false);
  assert.equal(isEditorTool("modes"), false);
  const fresh = savedLayout();
  assert.equal(fresh.right.order.includes("modes"), false);
  assert.equal(fresh.left.order.includes("modes"), false);
  assert.deepEqual(fresh.modesDock, { side: "right", band: "center", index: 5 });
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
  assert.deepEqual(migrated.modesDock, { side: "left", band: "top", index: 2 });
  assert.deepEqual(railBandItems(migrated, "left", "top").slice(0, 4), ["dashboard", "projects", "modes", "explorer"]);
});

test("Chat and Agent History restore as one AI History panel at the open location", () => {
  for (const bottom of [false, true]) {
    writeState("layout", {
      left: { order: ["projects", "chat"], active: "chat", open: !bottom },
      right: { order: ["skills", "history"], active: "skills", open: false },
      bottomTools: bottom ? ["terminal", "chat"] : [], bottomOpen: bottom, bottomTab: "chat",
    });
    const layout = savedLayout();
    const tools = [...layout.left.order, ...layout.right.order, ...layout.bottomTools];
    assert.equal(tools.filter(id => id === "history").length, 1);
    assert.equal(tools.includes("chat"), false);
    assert.equal(bottom ? layout.bottomTab : layout.left.active, "history");
    writeState("layout", layout);
    assert.deepEqual(savedLayout(), layout);
  }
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
  assert.equal(left.order[left.topCount + left.centerCount], "projects");
  writeState("layout", null);
});

test("Dashboard defaults to top left, shifts existing top docks once, and moves without opening a side panel", () => {
  assert.equal(isToolId("dashboard"), false);
  assert.equal(isEditorTool("dashboard"), false);
  writeState("layout", null);
  const fresh = savedLayout();
  assert.deepEqual(fresh.dashboardDock, { side: "left", band: "top", index: 0 });

  writeState("layout", {
    left: { order: ["explorer", "projects"], topCount: 1, centerCount: 1, active: "explorer", open: true },
    settingsDock: { side: "left", band: "top", index: 0 },
  });
  const migrated = savedLayout();
  const top = railBandItems(migrated, "left", "top");
  assert.deepEqual(top.slice(0, 3), ["dashboard", "settings", "explorer"]);
  assert.deepEqual(railBandItems(migrated, "left", "center"), ["scm", "projects", "pullRequests", "issues"]);
  writeState("layout", migrated);
  assert.deepEqual(railBandItems(savedLayout(), "left", "top"), top);

  useLayout.setState({ ...fresh, left: { ...fresh.left, open: false }, right: { ...fresh.right, open: false } });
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
  assert.deepEqual(fresh.scmDock, { side: "left", band: "center", index: 0 });

  writeState("layout", {
    left: { order: ["projects", "scm", "explorer"], topCount: 3, active: "scm", open: true },
    right: { order: ["skills"], topCount: 1, active: "skills", open: false },
  });
  const migrated = savedLayout();
  assert.equal(migrated.left.order.includes("scm"), false);
  assert.equal(migrated.left.active, "projects");
  assert.deepEqual(migrated.scmDock, { side: "left", band: "top", index: 2 });
  assert.deepEqual(railBandItems(migrated, "left", "top").slice(0, 4), ["dashboard", "projects", "scm", "explorer"]);

  useLayout.setState({ ...fresh, left: { ...fresh.left, open: false }, right: { ...fresh.right, open: false } });
  useLayout.getState().moveTool("scm", "right", 0, "bottom");
  const moved = useLayout.getState();
  assert.deepEqual(moved.scmDock, { side: "right", band: "bottom", index: 0 });
  assert.equal(moved.left.open, false);
  assert.equal(moved.right.open, false);
  assert.equal(railBandItems(moved, "right", "bottom")[0], "scm");
});

test("reset restores both rails and bottom tools across reload without changing visibility or sizes", () => {
  writeState("layout", null);
  writeState("railPreferences", {});
  const fresh = savedLayout();
  useLayout.setState({ ...fresh, railLabels: true, railPreferences: { hidden: ["issues"], actions: [] } });
  const layout = useLayout.getState();
  layout.moveTool("dashboard", "right", 1, "center");
  layout.moveTool("modes", "left", 0, "top");
  layout.moveTool("settings", "right", 0, "top");
  layout.moveTool("scm", "right", 0, "bottom");
  layout.moveTool("search", "left", 0, "center");
  layout.moveTool("terminal", "right", 0, "center");
  layout.moveToBottom("history");
  layout.moveTool("bottom-panel", "left", 0, "top");
  layout.setSideWidth("left", 355);
  layout.showTool("models");
  const before = useLayout.getState();
  layout.resetRailOrder();
  const reset = useLayout.getState();
  assert.deepEqual(reset.railPreferences.hidden, ["issues"]);
  assert.equal(reset.railLabels, true);
  for (const state of [reset, savedLayout()]) {
    for (const side of ["left", "right"]) {
      for (const band of ["top", "center", "bottom"]) {
        assert.deepEqual(railBandItems(state, side, band), railBandItems(fresh, side, band));
      }
      assert.equal(state[side].open, before[side].open);
      assert.equal(state[side].width, before[side].width);
    }
    assert.equal(state.right.active, "models");
    assert.equal(state.left.active, "explorer");
    assert.equal(state.bottomInRail, false);
    assert.equal(state.bottomOpen, before.bottomOpen);
    assert.deepEqual(state.bottomTools, fresh.bottomTools);
    assert.equal(state.bottomTab, "terminal");
  }
});

test("tools and launchers can be placed in the vertically centered rail band and survive reload", () => {
  writeState("layout", null);
  writeState("railPreferences", {});
  const fresh = savedLayout();
  const rightCenter = railBandItems(fresh, "right", "center");

  useLayout.setState({ ...fresh, left: { ...fresh.left, open: false }, right: { ...fresh.right, open: false } });
  useLayout.getState().moveTool("search", "left", 1, "center");
  useLayout.getState().moveTool("settings", "left", 2, "center");
  useLayout.getState().moveTool("help", "right", 0, "center");
  const moved = useLayout.getState();
  assert.equal(moved.left.centerCount, 3);
  assert.deepEqual(railBandItems(moved, "left", "center"), ["scm", "search", "settings", "pullRequests", "issues"]);
  assert.deepEqual(railBandItems(moved, "right", "center"), ["help", ...rightCenter]);
  assert.equal(railBandItems(moved, "right", "top").includes("search"), false);
  assert.equal(railBandItems(moved, "left", "bottom").includes("settings"), false);

  const reloaded = savedLayout();
  assert.equal(reloaded.left.centerCount, 3);
  assert.deepEqual(railBandItems(reloaded, "left", "center"), ["scm", "search", "settings", "pullRequests", "issues"]);
  assert.deepEqual(railBandItems(reloaded, "right", "center"), ["help", ...rightCenter]);

  useLayout.getState().moveToBottom("search");
  const afterBottom = useLayout.getState();
  assert.equal(afterBottom.left.centerCount, 2);
  assert.deepEqual(railBandItems(afterBottom, "left", "center"), ["scm", "settings", "pullRequests", "issues"]);
  assert.deepEqual(afterBottom.scmDock, { side: "left", band: "center", index: 0 });
  assert.deepEqual(afterBottom.settingsDock, { side: "left", band: "center", index: 1 });
});
