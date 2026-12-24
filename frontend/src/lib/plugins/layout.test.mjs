import { registerHooks } from "node:module";
import test from "node:test";
import assert from "node:assert/strict";

test("migrated Plugins moves to either rail and survives reload", async () => {
  const mock = `
    let saved = { left: { order: ["tasks", "projects"], active: "tasks", open: false },
                  right: { order: ["aichat", "skills", "history"], topCount: 2, active: "aichat", open: false } };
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
    const { useLayout, savedLayout, sideOf } = await import("../stores/layout.ts");
    useLayout.getState().hydrate();
    const before = useLayout.getState();
    assert.equal(sideOf(before, "plugins"), "right");
    assert.ok(![...before.left.order, ...before.right.order].includes("aichat"));
    assert.equal(before.right.active, "skills");
    assert.deepEqual(before.right.order.slice(before.right.topCount), ["history", "acpx"]);
    assert.equal(before.left.open, false);
    assert.equal(before.right.open, false);
    assert.equal(before.left.active, "tasks");
    for (const side of ["left", "right"]) {
      useLayout.getState().moveTool("plugins", side, 0, "bottom");
      const state = savedLayout();
      assert.equal(sideOf(state, "plugins"), side);
      assert.equal(state[side].active, "plugins");
      assert.equal(state[side].open, true);
      assert.equal(state[side].order[state[side].topCount], "plugins");
      assert.equal([...state.left.order,...state.right.order].filter(id=>id==="plugins").length, 1);
      for (const rail of ["left","right"]) {
        assert.deepEqual(state[rail].order.filter(id=>id!=="plugins"), before[rail].order.filter(id=>id!=="plugins"));
      }
    }
    for (const tool of ["plugins", "projects"]) {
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
    assert.deepEqual(savedLayout().bottomTools, [...before.bottomTools, "plugins", "projects"]);
    useLayout.getState().moveTool("projects", "right");
    assert.deepEqual(savedLayout().bottomTools, [...before.bottomTools, "plugins"]);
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
  } finally {
    hooks.deregister();
  }
});
