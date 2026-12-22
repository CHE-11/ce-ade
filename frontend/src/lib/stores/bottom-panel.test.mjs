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
    layout.moveTool("bottom-panel", "left", 1, "top");
    layout.moveTool("projects", "left", 2, "top");
    assert.equal(savedLayout().bottomDock.index, 0);
    layout.moveTool("projects", "left", 0, "top");
    assert.equal(savedLayout().bottomDock.index, 1);
  } finally {
    hooks.deregister();
  }
});
