import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith("./") && !name.endsWith(".ts") ? name + ".ts" : name, context);
  },
});
const { securityRoles, securityProblem, BUILTIN_MODES, blankTurnMode, cloneAsCustom, engineOf, mergeCatalog, modeOf, modeProviders, modeSpecOf, multiProviderMode, previewPrompt, reviewLoopMode, sequenceMode, validateMode, visibleModes } = await import("./agent-modes.ts");
const { addEdge, addNode, addNodeWithId, canAddEdge, duplicateNode, layoutModeGraph, moveNodeOrder, removeEdge, removeNode, updateEdge } = await import("./mode-graph.ts");
const { catalogWorkModes, nextWorkMode, planBuildAction, workModeOf } = await import("./agent-work-modes.ts");
const { slashCommands, slashEffects } = await import("./agent-slash.ts");
hooks.deregister();

test("built-in catalog keeps the work modes and their engines", () => {
  assert.deepEqual(BUILTIN_MODES.map((mode) => mode.id), ["agent", "cheap", "ask", "debug", "jev", "simple", "swarm", "security-test"]);
  assert.equal(engineOf(modeOf("agent", [])), "turn");
  assert.equal(engineOf(modeOf("cheap", [])), "cheap");
  assert.equal(engineOf(modeOf("swarm", [])), "swarm");
  assert.equal(workModeOf("plan").permission, "read-project-strict");
  assert.equal(workModeOf("simple").directive, "");
  assert.equal(nextWorkMode("agent").id, "cheap");
  assert.equal(planBuildAction("plan").disabled, true);
});

test("old overrides cannot resurrect Plan; /plan reserves a request, not a mode", () => {
  const saved = [{ ...modeOf("agent"), id: "plan", permission: "full-access" }];
  assert.equal(modeOf("plan", saved).id, "ask");
  assert.ok(!visibleModes(saved).some(mode => mode.id === "plan"));
  assert.equal(slashCommands([])[0].kind, "request");
  assert.equal(slashEffects("/plan a change", []).mode, null);
  assert.equal(slashEffects("/ask /plan details", []).mode, "ask");
});

test("Security Test locks the graph and preserves all three role settings", () => {
  const mode = modeOf("security-test", []);
  assert.equal(mode.slash, mode.id);
  assert.ok(validateMode(mode));
  const providers = ["claude", "pi", "codex"];
  securityRoles(mode).forEach((role, i) => {
    role.provider = providers[i];
    role.model = "model-" + i;
    role.thinking = "high";
  });
  assert.equal(validateMode(mode), null);
  assert.ok(securityProblem(mode, providers.slice(1)));
  mode.permission = "full-access";
  mode.graph.nodes[1].tools = ["tasks"];
  mode.graph.edges = [];
  const saved = modeOf(mode.id, JSON.parse(JSON.stringify([mode])));
  const spec = modeSpecOf(saved);
  assert.equal(spec.engine, "pipeline");
  assert.equal(spec.permission, "read-project-strict");
  assert.deepEqual(spec.tools, ["read_file", "search_code", "list_directory", "git_history", "git_diff"]);
  assert.deepEqual(modeProviders(saved), providers);
  assert.deepEqual(spec.graph.nodes.map(n => n.kind), ["parallel", "review", "review", "join", "finish"]);
  assert.equal(spec.graph.edges.length, 5);
  assert.ok(spec.graph.nodes.every(n => n.isolate && !n.tools.length && n.permission === spec.permission));
  assert.equal(spec.graph.nodes.at(-1).provider, "codex");
  assert.equal(spec.graph.nodes.at(-1).thinking, "high");
  assert.equal(spec.graph.nodes.at(-1).model, "model-2");
  securityRoles(saved)[0].provider = "CODEX";
  assert.ok(validateMode(saved));
  securityRoles(saved)[0].provider = "alias";
  assert.ok(validateMode(saved));
  assert.equal(modeSpecOf(multiProviderMode("mix", "Mix", providers)).graph.nodes.at(-1).provider, null);
});

test("Security Test keeps only selected review tools and respects snapshot-only saves", () => {
  const mode = modeOf("security-test", []);
  const restore = tools => modeOf(mode.id, JSON.parse(JSON.stringify([{ ...mode, tools }])));
  const saved = restore(["read_file", "tasks", "git_history", "read_file"]);
  assert.deepEqual(modeSpecOf(saved).tools, ["read_file", "git_history"]);
  assert.deepEqual(modeSpecOf(restore([])).tools, []);
  assert.deepEqual(modeSpecOf(restore(null)).tools, []);
  assert.deepEqual(cloneAsCustom(saved, "copy", "Copy").tools, []);
});

test("legacy custom Security Test survives the new built-in", () => {
  const legacy = { ...blankTurnMode("legacy", "Legacy"), id: "security-test", slash: "security-test" };
  const catalog = mergeCatalog([legacy, blankTurnMode("security-test-custom", "Taken")]);
  assert.equal(catalog.find(m => m.label === "Legacy").id, "security-test-custom-2");
  assert.equal(catalog.find(m => m.id === legacy.id).builtin, true);
});

test("Jev routes a single reply and can precede a custom workflow", () => {
  const jev = modeOf("jev", []);
  assert.equal(validateMode(jev), null);
  assert.equal(modeSpecOf(jev).engine, "pipeline");
  assert.deepEqual(modeSpecOf(jev).graph.nodes.map(node => node.kind), ["jev", "finish"]);
  assert.ok(catalogWorkModes().some(mode => mode.id === "jev"));
  const mode = sequenceMode("routed", "Routed");
  const { graph, id } = addNodeWithId(mode.graph, "jev", "Jev router");
  assert.equal(validateMode({ ...mode, graph }), null);
  assert.ok(graph.edges.some(edge => edge.from === id && edge.to === mode.graph.nodes[0].id));
  assert.deepEqual(removeNode(graph, id), mode.graph);
  const duplicate = addNodeWithId(graph, "jev", "Second router");
  assert.match(validateMode({ ...mode, graph: duplicate.graph }), /one Jev/);
});

test("All models is opt-in and only travels with a Jev router", () => {
  const jev = modeOf("jev", []);
  assert.equal(jev.context.allModels, false);
  delete jev.context.allModels;
  assert.equal(modeOf("jev", [jev]).context.allModels, false);
  assert.equal(modeSpecOf(jev).jevAllModels, undefined);
  jev.context.allModels = true;
  assert.equal(modeSpecOf(modeOf("jev", [jev])).jevAllModels, true);
  const custom = cloneAsCustom(jev, "routed", "Routed");
  assert.equal(modeSpecOf(custom).jevAllModels, true);
  custom.graph = sequenceMode("plain", "Plain").graph;
  assert.equal(modeSpecOf(custom).jevAllModels, undefined);
});

test("saved overlays and custom modes merge into the catalog", () => {
  const custom = sequenceMode("research-then-act", "Research then act");
  const overlay = { ...modeOf("agent", []), hint: "Edited agent hint" };
  const merged = mergeCatalog([overlay, custom]);
  assert.equal(merged.find((mode) => mode.id === "agent")?.hint, "Edited agent hint");
  assert.equal(merged.some((mode) => mode.id === "research-then-act"), true);
  assert.equal(engineOf(custom), "pipeline");
  assert.equal(modeSpecOf(custom).engine, "pipeline");
  assert.match(previewPrompt(modeOf("ask", [])), /<!-- ce-ade-mode -->/);
});

test("hidden modes leave the picker but stay resolvable", () => {
  const hidden = mergeCatalog([{ ...modeOf("ask", []), hidden: true }]);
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

test("nodes can be added with distinct providers, duplicated in parallel, and connected safely", () => {
  const council = multiProviderMode("council", "Council", ["claude", "codex"]);
  assert.equal(validateMode(council), null);
  assert.deepEqual(modeProviders(council), ["claude", "codex"]);
  assert.equal(engineOf(council), "pipeline");

  const reviewed = reviewLoopMode("build-review", "Build & Review", "codex", "claude");
  assert.equal(validateMode(reviewed), null);
  assert.deepEqual(modeProviders(reviewed), ["codex", "claude"]);

  const single = blankTurnMode("ask-codex", "Ask Codex");
  single.graph.nodes[0].provider = "codex";
  assert.equal(engineOf(single), "pipeline");
  assert.equal(modeSpecOf(single).graph?.nodes[0].provider, "codex");

  const withParallel = addNodeWithId(single.graph, "review", "Claude check", {
    provider: "claude",
    model: "claude-sonnet-4-6",
    afterId: single.graph.nodes[0].id,
    placement: "parallel",
  });
  assert.equal(withParallel.graph.nodes.find((node) => node.id === withParallel.id)?.provider, "claude");
  assert.equal(withParallel.graph.edges.some((edge) => edge.from === withParallel.id && edge.to === "finish"), true);

  // Removing and re-adding never collides on node ids
  const trimmed = removeNode(withParallel.graph, withParallel.id);
  const readded = addNodeWithId(trimmed, "review", "Second review", { provider: "antigravity" });
  assert.equal(new Set(readded.graph.nodes.map((node) => node.id)).size, readded.graph.nodes.length);

  // Duplicate and edge editing prevent cycles
  const dup = duplicateNode(readded.graph, readded.id, "parallel");
  assert.equal(dup.graph.nodes.length, readded.graph.nodes.length + 1);
  assert.equal(canAddEdge(dup.graph, "finish", "turn"), false);
  const connected = addEdge(dup.graph, "turn", dup.id, "on-fix");
  const updated = updateEdge(connected, "turn", dup.id, "on-escalate");
  assert.equal(updated.edges.find((edge) => edge.from === "turn" && edge.to === dup.id)?.when, "on-escalate");
  const disconnected = removeEdge(updated, "turn", dup.id);
  assert.equal(disconnected.edges.some((edge) => edge.from === "turn" && edge.to === dup.id), false);

  const reordered = moveNodeOrder(dup.graph, dup.id, -1);
  assert.equal(reordered.nodes.length, dup.graph.nodes.length);
});
