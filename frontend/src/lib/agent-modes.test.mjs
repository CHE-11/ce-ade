import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { BUILTIN_MODES, blankTurnMode, cloneAsCustom, engineOf, mergeCatalog, modeOf, modeSpecOf, previewPrompt, sequenceMode, visibleModes } = await import("./agent-modes.ts");
const { addNode, layoutModeGraph, removeNode } = await import("./mode-graph.ts");
const { catalogWorkModes, nextWorkMode, planBuildAction, workModeOf } = await import("./agent-work-modes.ts");
hooks.deregister();

test("built-in catalog keeps the seven work modes and their engines", () => {
  assert.deepEqual(BUILTIN_MODES.map((mode) => mode.id), ["plan", "agent", "cheap", "ask", "debug", "simple", "swarm"]);
  assert.equal(engineOf(modeOf("agent", [])), "turn");
  assert.equal(engineOf(modeOf("cheap", [])), "cheap");
  assert.equal(engineOf(modeOf("swarm", [])), "swarm");
  assert.equal(workModeOf("plan").permission, "read-project-strict");
  assert.equal(workModeOf("simple").directive, "");
  assert.equal(nextWorkMode("agent").id, "cheap");
  assert.equal(planBuildAction("plan").workMode, "agent");
});

test("saved overlays and custom modes merge into the catalog", () => {
  const custom = sequenceMode("research-then-act", "Research then act");
  const overlay = { ...BUILTIN_MODES[1], hint: "Edited agent hint", graph: BUILTIN_MODES[1].graph };
  const merged = mergeCatalog([overlay, custom]);
  assert.equal(merged.find((mode) => mode.id === "agent")?.hint, "Edited agent hint");
  assert.equal(merged.some((mode) => mode.id === "research-then-act"), true);
  assert.equal(engineOf(custom), "pipeline");
  assert.equal(modeSpecOf(custom).engine, "pipeline");
  assert.match(previewPrompt(modeOf("ask", [])), /<!-- ce-ade-mode -->/);
});

test("hidden modes leave the picker but stay resolvable", () => {
  const hidden = mergeCatalog([{ ...BUILTIN_MODES[3], hidden: true }]);
  assert.equal(visibleModes(hidden).some((mode) => mode.id === "ask"), false);
  assert.equal(modeOf("ask", hidden).id, "ask");
  assert.equal(catalogWorkModes().some((mode) => mode.id === "agent"), true);
});

test("flowchart layout and edits stay connected", () => {
  const mode = blankTurnMode("notes", "Notes");
  const grown = addNode(mode.graph, "review", "Review");
  const layout = layoutModeGraph(grown);
  assert.equal(layout.nodes.length, grown.nodes.length);
  assert.ok(layout.edges.length >= 2);
  const shrunk = removeNode(grown, grown.nodes.find((node) => node.kind === "review").id);
  assert.equal(shrunk.nodes.some((node) => node.kind === "review"), false);
  const clone = cloneAsCustom(modeOf("cheap", []), "cheap-copy", "Cheap copy");
  assert.equal(clone.builtin, false);
  assert.equal(engineOf(clone), "pipeline");
});
