import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

test("bottom panel shares the right rail slot and remembers its dock across close and reload", async () => {
  const mock = `
    let saved = { bottomTab: "activity", bottomOpen: true };
    export const readState = (_, fallback) => fallback === null ? saved : fallback;
    export const writeState = (_, value) => { saved = structuredClone(value) };
    export const flushWorkspaceState = async () => {};
  `;
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === "../sidekick-navigation") return next(name + ".ts", context);
      return name === "../workspace-state"
        ? { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) }
        : next(name, context);
    },
  });
  try {
    const { useLayout, savedLayout } = await import("./layout.ts");
    const layout = useLayout.getState();
    layout.hydrate();
    assert.equal(useLayout.getState().bottomInRail, false);
    assert.equal(useLayout.getState().bottomTab, "terminal", "retired Activity tab falls back to Terminal");
    layout.showTool("skills");
    layout.update({ bottomInRail: true, bottomCollapsed: false });
    assert.equal(savedLayout().right.open, false);
    assert.equal(savedLayout().bottomTab, "terminal");
    layout.showTool("skills");
    assert.equal(savedLayout().bottomOpen, false);
    assert.equal(savedLayout().bottomInRail, true);
    layout.toggleBottom("terminal");
    assert.equal(savedLayout().right.open, false);
    assert.equal(savedLayout().bottomTab, "terminal");
    layout.update({ bottomInRail: false });
    layout.showTool("skills");
    assert.equal(savedLayout().bottomOpen, true);
    assert.equal(savedLayout().right.open, true);

    for (const side of ["left", "right"]) {
      for (const band of ["top", "bottom"]) {
        layout.update({ bottomOpen: false, bottomCollapsed: true });
        layout.showTool("projects");
        layout.showTool("skills");
        layout.moveTool("bottom-panel", side, 0, band);
        const saved = savedLayout();
        assert.deepEqual(saved.bottomDock, { side, band, index: 0 });
        assert.equal(saved.bottomOpen, true);
        assert.equal(saved.bottomCollapsed, false);
        assert.equal(saved[side].open, false);
        assert.equal(saved[side === "left" ? "right" : "left"].open, true);
        layout.showTool(side === "left" ? "projects" : "skills");
        assert.equal(savedLayout().bottomOpen, false);
        layout.toggleBottom();
        assert.equal(savedLayout()[side].open, false);
      }
    }
    layout.moveTool("projects", "left", 0, "top");
    layout.moveTool("bottom-panel", "left", 1, "top");
    layout.moveTool("projects", "left", 2, "top");
    assert.equal(savedLayout().bottomDock.index, 0);
    layout.moveTool("projects", "left", 0, "top");
    assert.equal(savedLayout().bottomDock.index, 1);

    const tabs = ["terminal", "errors"];
    assert.deepEqual(savedLayout().bottomTools, tabs);
    layout.update({ bottomInRail: false });
    for (const tab of tabs) {
      layout.moveTool(tab, "left");
      assert.equal(savedLayout().left.active, tab);
      assert.ok(!savedLayout().bottomTools.includes(tab));
      assert.notEqual(savedLayout().bottomTab, tab);
      layout.moveTool(tab, "right");
      layout.toggleBottom(tab);
      assert.equal(savedLayout().right.open, false);
      layout.showTool(tab);
      assert.equal(savedLayout().right.active, tab);
      assert.equal(savedLayout().right.open, true);
    }
    assert.equal(savedLayout().bottomTab, null);
    assert.equal(savedLayout().bottomOpen, false);
    for (const tab of tabs) {
      layout.moveToBottom(tab);
      const state = savedLayout();
      assert.equal(state.bottomTab, tab);
      assert.ok(!state.right.order.includes(tab));
      assert.ok(!state.left.order.includes(tab));
    }
    assert.deepEqual(savedLayout().bottomTools, tabs);

    layout.update({ bottomOpen: false, bottomCollapsed: true });
    layout.moveToBottom("history", 1);
    layout.moveToBottom("search", 0);
    const moved = savedLayout();
    assert.deepEqual(moved.bottomTools, ["search", "terminal", "history", ...tabs.slice(1)]);
    assert.equal(moved.bottomTab, "search");
    assert.equal(moved.bottomOpen, true);
    assert.equal(moved.bottomCollapsed, false);
    assert.ok(!moved.right.order.includes("search"));
    assert.ok(!moved.right.order.includes("history"));

    layout.moveTool("search", "right", 0, "top");
    layout.moveTool("terminal", "left", 0, "bottom");
    const restored = savedLayout();
    assert.equal(restored.right.order[0], "search");
    assert.equal(restored.left.topCount, moved.left.topCount);
    assert.equal(restored.left.order[restored.left.topCount + restored.left.centerCount], "terminal");
    assert.equal(restored.left.active, "terminal");
    assert.deepEqual(restored.bottomTools, ["history", ...tabs.slice(1)]);
  } finally {
    hooks.deregister();
  }
});
