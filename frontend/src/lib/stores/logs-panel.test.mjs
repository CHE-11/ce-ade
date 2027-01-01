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
const { savedLayout, useLayout, isEditorTool, TOOL_LABELS } = await import("./layout.ts");
hooks.deregister();

test("Logs replaces the three bottom tools and follows an explicit move", () => {
  const fresh = savedLayout();
  assert.deepEqual(fresh.right.order.slice(fresh.right.topCount + fresh.right.centerCount), ["endpointer", "codeGraph", "logs"]);
  assert.deepEqual(fresh.bottomTools, ["terminal", "errors"]);
  assert.equal(isEditorTool("logs"), true);
  assert.equal(TOOL_LABELS.logs, "Logs");
  writeState("layout", {
    left: { order: ["explorer"] }, right: { order: ["skills", "acpx"], topCount: 1 },
    bottomOpen: true, bottomTab: "focus", bottomTools: ["terminal", "agent", "errors", "completion", "focus"],
  });
  useLayout.getState().hydrate();
  const layout = useLayout.getState();
  assert.deepEqual(layout.right.order.slice(layout.right.topCount + layout.right.centerCount), ["endpointer", "codeGraph", "logs"]);
  assert.equal(layout.logsTab, "focus");
  assert.equal(layout.right.active, "logs");
  assert.equal(layout.right.open, true);
  assert.equal(layout.bottomOpen, false);
  assert.deepEqual(layout.bottomTools, ["terminal", "errors"]);
  layout.update({ logsTab: "sessions" });
  layout.moveToBottom("logs");
  const moved = savedLayout();
  assert.deepEqual(moved.bottomTools, ["terminal", "errors", "logs"]);
  assert.equal(moved.logsTab, "sessions");
  assert.equal(moved.right.order.includes("logs"), false);
  layout.moveTool("logs", "left", 0, "bottom");
  const left = savedLayout();
  assert.equal(left.left.order[left.left.topCount + left.left.centerCount], "logs");
  assert.equal(left.bottomTools.includes("logs"), false);
  assert.equal(left.right.order.includes("logs"), false);
});

test("old log rail placements merge once and preserve the active view", () => {
  writeState("layout", {
    left: { order: ["explorer", "focus", "completion"], topCount: 1, active: "focus", open: true },
    right: { order: ["skills", "acpx"], topCount: 1 },
    bottomTools: ["agent", "terminal", "errors"], bottomTab: "agent",
  });
  const layout = savedLayout();
  assert.deepEqual(layout.left.order.slice(layout.left.topCount + layout.left.centerCount), ["logs", "connect"]);
  assert.equal(layout.left.active, "logs");
  assert.equal(layout.logsTab, "focus");
  assert.ok(!layout.right.order.includes("logs"));
  assert.deepEqual(layout.bottomTools, ["terminal", "errors"]);
});

test("an open legacy agent log retains the original sidebar settings", () => {
  writeState("layout", {
    sideView: "tasks", sideWidth: 350, sideOpen: false, agentWidth: 420, bottomTab: "agent", bottomOpen: true,
  });
  const layout = savedLayout();
  assert.equal(layout.left.width, 350);
  assert.equal(layout.left.open, false);
  assert.equal(layout.left.active, "tasks");
  assert.equal(layout.right.width, 420);
  assert.equal(layout.right.active, "logs");
  assert.equal(layout.logsTab, "daemon");
  assert.deepEqual(layout.right.order.slice(layout.right.topCount + layout.right.centerCount), ["endpointer", "codeGraph", "logs"]);
  writeState("layout", layout);
  assert.deepEqual(savedLayout(), layout);
});

test("resource tabs restore without changing the AI Usage tool", () => {
  for (const logsTab of ["usage", "processes", "worktree", "daemonTest"]) {
    writeState("layout", { logsTab });
    const layout = savedLayout();
    assert.equal(layout.logsTab, logsTab);
    assert.ok(layout.right.order.includes("usage"));
  }
  writeState("layout", { logsTab: "acpx" });
  assert.equal(savedLayout().logsTab, "daemon");
  writeState("layout", { logsTab: "paseo" });
  assert.equal(savedLayout().logsTab, "daemon");
});

test("an invalid log selection falls back without moving an explicitly docked Logs panel", () => {
  writeState("layout", { logsTab: "old", bottomTab: "logs", bottomTools: ["logs", "terminal", "errors"] });
  const layout = savedLayout();
  assert.equal(layout.logsTab, "completion");
  assert.equal(layout.bottomTab, "logs");
  assert.equal(layout.right.order.includes("logs"), false);
});
