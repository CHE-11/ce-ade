import { registerHooks } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";
import { migrateViewTab } from "../sidekick-navigation.ts";

test("the merged Skills & Plugins tool replaces saved Plugins placements, moves to either rail and survives reload", async () => {
  const mock = `
    let saved = { left: { order: ["tasks", "projects"], active: "tasks", open: false },
                  right: { order: ["aichat", "skills", "plugins", "history"], topCount: 3, active: "plugins", open: true },
                  modesDock: { side: "right", band: "top", index: 2 },
                  dashboardDock: { side: "right", band: "top", index: 0 } };
    export const readState = (_, fallback) => fallback === null ? saved : fallback;
    export const writeState = (_, value) => { saved = structuredClone(value) };
    export const flushWorkspaceState = async () => {};
  `;
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === "../sidekick-navigation") return next(name + ".ts", context);
      return name === "../workspace-state" ? {shortCircuit:true,url:"data:text/javascript,"+encodeURIComponent(mock)} : next(name, context);
    },
  });
  try {
    const { useLayout, savedLayout, sideOf, railBandItems, isEditorTool } = await import("../stores/layout.ts");
    useLayout.getState().hydrate();
    const before = useLayout.getState();
    assert.equal(sideOf(before, "skills"), "right");
    assert.equal(sideOf(before, "plugins"), null);
    assert.deepEqual(railBandItems(before, "right", "top").slice(0, 3), ["dashboard", "skills", "modes"]);
    assert.ok(![...before.left.order, ...before.right.order].includes("aichat"));
    assert.equal(before.right.active, "skills");
    assert.deepEqual(railBandItems(before, "right", "bottom"), ["history", "endpointer", "codeGraph", "logs"]);
    assert.equal(before.left.open, false);
    assert.equal(before.right.open, true);
    assert.equal(before.left.active, "tasks");
    for (const side of ["left", "right"]) {
      useLayout.getState().moveTool("skills", side, 0, "bottom");
      const state = savedLayout();
      assert.equal(sideOf(state, "skills"), side);
      assert.equal(state[side].active, "skills");
      assert.equal(state[side].open, true);
      assert.equal(railBandItems(state, side, "bottom")[0], "skills");
      assert.equal([...state.left.order,...state.right.order].filter(id=>id==="skills").length, 1);
      for (const rail of ["left","right"]) {
        assert.deepEqual(state[rail].order.filter(id=>id!=="skills"), before[rail].order.filter(id=>id!=="skills"));
      }
    }
    for (const tool of ["skills", "projects"]) {
      useLayout.getState().moveToBottom(tool);
      const moved = savedLayout();
      assert.equal(sideOf(moved, tool), null);
      assert.equal(moved.bottomTab, tool);
      assert.equal(moved.bottomOpen, true);
      assert.equal(moved.bottomInRail, false);
      useLayout.getState().toggleTool(tool);
      assert.equal(savedLayout().bottomOpen, false);
      useLayout.getState().showTool(tool);
      assert.equal(savedLayout().bottomOpen, true);
    }
    assert.deepEqual(savedLayout().bottomTools, [...before.bottomTools, "skills", "projects"]);
    useLayout.getState().moveTool("projects", "right");
    assert.deepEqual(savedLayout().bottomTools, [...before.bottomTools, "skills"]);
    assert.equal(savedLayout().bottomTab, "terminal");
    assert.equal(sideOf(savedLayout(), "projects"), "right");
    for (const sidekickView of ["Commands", "Chat Stats"]) {
      const layout = useLayout.getState();
      layout.update({sidekickView});
      layout.showTool("sidekick");
      const state = savedLayout();
      const slot = state[sideOf(state,"sidekick")];
      assert.equal(slot.open,true);
      assert.equal(slot.active,"sidekick");
      assert.equal(state.sidekickView,sidekickView);
    }

    // An open editor tab for the old panel becomes a Skills tab.
    const tab = { kind: "view", tool: "plugins", key: "v0123456789abcdef" };
    assert.deepEqual(migrateViewTab(tab), { ...tab, tool: "skills" });
    assert.equal(isEditorTool("plugins"), false);

    // Plugins was the only tool in its slot, and Skills lives elsewhere.
    useLayout.getState().update({
      left: { order: ["plugins"], topCount: 1, active: "plugins", open: true, width: 280 },
      right: { order: ["skills"], topCount: 1, active: "skills", open: false, width: 400 },
      bottomTools: ["terminal", "errors", "plugins"], bottomTab: "plugins",
    });
    const retired = savedLayout();
    assert.ok(![...retired.left.order, ...retired.right.order, ...retired.bottomTools].includes("plugins"));
    assert.ok(retired.left.order.includes(retired.left.active));
    assert.equal(retired.right.active, "skills");
    assert.equal(retired.bottomTab, "terminal");
  } finally {
    hooks.deregister();
  }
});
