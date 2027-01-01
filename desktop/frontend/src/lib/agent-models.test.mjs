import assert from "node:assert/strict";
import test from "node:test";
import { attachmentSupport, aiChatPresetChoices, presetChoices, filterPickerModels, modelIntelligence } from "./agent-models.ts";
import { rejectsImages, tokenPrice, composerModels, providerModels, sortModels, gatewayMetadata, orderAgents, DAEMON_AGENTS, reorderShown, runtimeAgents, BUILTIN_AGENTS, advertisedModelsFor, antigravityEffort, offeredThinking, clampThinking } from "./agent-models.ts";

const model = id => ({ id, name: id });

test("Model Ignore excludes providers, model names, qualified IDs and saved choices without changing manual visibility", () => {
  const models = [model("openai/gpt-5.1"), model("other/gpt-5x1"), model("other/old"), { id: "alias", name: "Preview 2" }, model("ok")];
  const rules = "  OPENAI/*  \r\n\n gpt-5.1\npreview ?\npi/other/old";
  const settings = { models: { pi: "alias" }, hiddenModels: { pi: ["ok"] }, modelIgnore: rules };
  const probe = [{ agent: "pi", models }];
  const preset = { provider: "pi", model: "alias", thinking: null };
  const choices = presetChoices(preset, settings, {}, probe);
  assert.deepEqual(choices.models.map(row => row.id), ["other/gpt-5x1"]);
  assert.ok(choices.problem);
  assert.equal(presetChoices(preset, { ...settings, modelIgnore: "" }, {}, probe).problem, null);
  assert.deepEqual(settings.hiddenModels.pi, ["ok"]);
  assert.equal(models.length, 5);
});

test("Model Ignore applies during discovery, including custom IDs and a provider's entire catalog", () => {
  const data = providerModels("pi", "safe", [], null, {}, "gpt-5.?\nanthropic\n*preview*");
  assert.equal(composerModels(data).resolve("openai/gpt-5.1"), "safe");
  assert.equal(composerModels(data).resolve("anthropic/custom"), "safe");
  assert.equal(composerModels(data).resolve("openai/gpt-5x1"), "openai/gpt-5x1");
  const blocked = providerModels("pi", "safe", [model("safe")], null, {}, "pi/*");
  assert.deepEqual(composerModels(blocked).catalog, []);
  assert.equal(composerModels(blocked).resolve("safe"), "");
});

test("Runaway choices stay bound to the selected provider", () => {
  const catalog = ["codex","claude"].map((agent,i)=>({agent,session:"ce-ade-models",cwd:"",models:[{id:"shared",name:"Shared",efforts:i?["low"]:["high"]}]}));
  assert.deepEqual(offeredThinking(catalog,"codex","shared"),["high"]);
  assert.deepEqual(offeredThinking(catalog,"claude","shared"),["low"]);
  assert.equal(offeredThinking(catalog,"claude","missing"),null);
});

test("AI Chat presets revalidate the gateway, visible model and current reasoning options", () => {
  const preset = { provider: "vercel", model: "a", thinking: "xhigh" };
  const catalog = [{ ...model("a"), reasoningEfforts: ["low", "extra-high"] }];
  const check = (patch = {}, models = catalog, hidden = [], configured = true) =>
    aiChatPresetChoices({ ...preset, ...patch }, models, hidden, configured, false);
  assert.equal(check().problem, null);
  assert.deepEqual(check().offered, ["low", "xhigh"]);
  assert.match(check({ provider: "retired" }).problem, /provider/i);
  assert.match(check({}, catalog, [], false).problem, /key/i);
  assert.match(check({}, catalog, ["a"]).problem, /disabled/i);
  assert.match(check({ model: "gone" }).problem, /unavailable/i);
  assert.match(check({ thinking: "high" }).problem, /thinking/i);
  assert.match(check({ thinking: "obsolete" }, [model("a")]).problem, /thinking/i);
  assert.equal(check({}, [model("a")]).problem, null);
  assert.ok(check({}, [{ ...model("a"), reasoning: false }]).problem);
  assert.equal(check({ thinking: "" }, [{ ...model("a"), reasoning: false }]).problem, null);
  assert.ok(aiChatPresetChoices(preset, [], [], true, true).problem);
});

test("presets respect provider-specific thinking, hidden models and discovery", () => {
  const settings = { models: { pi: "retired" }, hiddenModels: { pi: ["hidden"] } };
  const preset = { provider: "pi", model: "a", thinking: "high" };
  const rows = [{ agent: "pi", models: [{ ...model("a"), efforts: ["low"] }, model("hidden")] }];
  const choices = presetChoices(preset, settings, {}, rows);
  assert.deepEqual(choices.models.map(row => row.id), ["a"]);
  assert.deepEqual(choices.offered, ["low"]);
  assert.ok(choices.problem);
  assert.equal(presetChoices({ ...preset, thinking: null }, settings, {}, rows).problem, null);
  assert.ok(presetChoices({ ...preset, model: "hidden" }, settings, {}, rows).problem);
  assert.ok(presetChoices({ ...preset, model: "retired" }, settings, {}, rows).problem);
  assert.equal(presetChoices(preset, settings, {}, null).problem, null);
  assert.deepEqual(presetChoices(preset, settings, { pi: [{ ...model("a"), reasoning: false }] }, null).offered, []);
});

test("file and image filters combine with each other, search and intelligence", () => {
  const files = { ...model("doc"), inputModalities: ["text", "image", "pdf"], reasoning: true };
  const images = { ...model("camera"), inputModalities: ["image", "text"], reasoning: false };
  const rows = [files, images, model("unknown"), { ...model("plain"), inputModalities: ["text"] }];
  assert.equal(attachmentSupport({ ...images, fileInput: true }), "files");
  assert.equal(attachmentSupport({ ...images, inputModalities: ["image", "video"] }), "files");
  const both = { files: true, images: true, intelligence: null };
  assert.deepEqual(filterPickerModels(rows, "", both), [files, images]);
  assert.deepEqual(filterPickerModels(rows, "", { ...both, files: false }), [images]);
  assert.deepEqual(filterPickerModels(rows, "", { ...both, images: false }), [files]);
  assert.deepEqual(filterPickerModels(rows, "cam", { ...both, intelligence: "medium" }), []);
  assert.deepEqual(filterPickerModels(rows, "cam", { ...both, intelligence: "low" }), [images]);
  assert.deepEqual(filterPickerModels(rows, "", { files: false, images: false, intelligence: null }), rows);
});

test("intelligence uses reasoning support and provider efforts, never price or missing metadata", () => {
  assert.equal(modelIntelligence({ ...model("unknown"), outputPerMillion: 100 }), undefined);
  assert.equal(modelIntelligence({ reasoning: false }), "low");
  assert.equal(modelIntelligence({ reasoning: true }), "medium");
  assert.equal(modelIntelligence({ reasoningEfforts: ["low", "medium"] }), "medium");
  for (const effort of ["high", "xhigh", "extra-high", "max"]) {
    assert.equal(modelIntelligence({ reasoningEfforts: ["none", effort] }), "high");
  }
  const quote = { ...model("a"), inputPerMillion: 1, outputPerMillion: 2, lastUpdated: "today", releaseDate: "today" };
  const probe = { agent: "pi", models: [{ ...model("a"), efforts: ["high"] }, { ...model("b"), efforts: ["low"] }] };
  assert.deepEqual(providerModels("pi", "", [quote], [probe]).rows.map(modelIntelligence), ["high", "medium"]);
});

test("image support follows the selected model, with provider data ahead of catalog prices", () => {
  const text = { ...model("plain"), inputModalities: ["text"] };
  const vision = { ...model("camera"), inputModalities: ["text", "image"] };
  const probe = { agent: "codex", session: "ce-ade-models", models: [text, vision, model("custom")] };
  const quotes = [{ ...vision, id: "plain", inputPerMillion: 1, outputPerMillion: 2, releaseDate: "2026-01-01", lastUpdated: "2026-01-01" }];
  const choices = composerModels(providerModels("codex", "plain", quotes, [probe]));
  assert.deepEqual(choices.catalog.map(row => row.inputModalities), [["text"], ["text", "image"], undefined]);
});

test("Ergo rejects images before discovery, explicit inputs win and unknown models remain usable", () => {
  assert.equal(rejectsImages("amazon/ergo-1.0", []), true);
  assert.equal(rejectsImages("ergo-1.0", []), true);
  assert.equal(rejectsImages("amazon/ergo-1.0", [{ id: "amazon/ergo-1.0", inputModalities: ["text", "image"] }]), false);
  assert.equal(rejectsImages("other/ergo-1.0", []), false);
  assert.equal(rejectsImages("unknown", [{ id: "unknown", inputModalities: [] }]), false);
  const probe = { agent: "pi", session: "ce-ade-models", models: [{ ...model("plain"), inputModalities: ["text", "audio"] }] };
  const choices = providerModels("pi", "", [], [{ agent: "pi", session: "old", models: [model("plain")] }, probe]);
  assert.equal(rejectsImages("plain", choices.rows), true);
});

test("Codex uses the Settings probe even when a chat advertises retired models", () => {
  const chats = [{ agent: "codex", session: "chat", models: [model("old")] }];
  assert.deepEqual(providerModels("codex", "old", [model("old")], chats).rows, []);
  const probe = { agent: "codex", session: "ce-ade-models", models: [model("new"), model("second")] };
  const provider = providerModels("codex", "new", [], [...chats, probe]);
  const choices = composerModels(provider, ["second"]);
  assert.deepEqual(choices.catalog.map(m => m.id), ["new"]);
  assert.equal(choices.resolve("old"), "new");
  assert.equal(choices.resolve("second"), "new");
  assert.equal(composerModels(provider).resolve("second"), "second");
  assert.equal(composerModels(provider, ["new", "second"]).resolve("second"), "");
});

test("a configured custom default and visible choices match Settings across chats", () => {
  const chats = ["a", "b"].map(session => ({ agent: "custom", session, models: [model(session)] }));
  const provider = providerModels("custom", "saved", [], chats);
  const choices = composerModels(provider, ["a"]);
  assert.deepEqual(choices.catalog.map(m => m.id), ["b", "saved"]);
  assert.equal(choices.resolve("a"), "saved");
  assert.equal(choices.resolve("b"), "b");
  assert.equal(choices.resolve(""), "");
  assert.equal(composerModels(provider, ["saved"]).resolve("saved"), "");
});

test("Claude aliases keep their runtime IDs and use the matching version's quote", () => {
  const models = ["Opus 5.5", "Sonnet 5.5", "Fable 5.2", "Haiku 5.5"].map(name => ({
    name, id: name.split(" ")[0].toLowerCase(),
  }));
  const catalog = models.map(({ name }, i) => ({
    name: "Claude " + name, id: "catalog-" + i, outputPerMillion: i, lastUpdated: "2026-10-01",
  }));
  catalog.unshift({ name: "Claude Opus 5.6", id: "claude-opus-5-6", outputPerMillion: 99 });
  const advertised = [{ agent: "claude", models: [...models, model("default"), {id: "claude-opus-5-6", name: "Opus 5.5"}] }];
  const { rows } = providerModels("claude", "", catalog, advertised);
  models.forEach(({ id }, i) => {
    assert.equal(rows[i].id, id);
    assert.equal(rows[i].outputPerMillion, i);
    assert.equal(rows[i].lastUpdated, "2026-10-01");
  });
  assert.ok(Number.isNaN(rows[4].outputPerMillion));
  assert.equal(rows[5].outputPerMillion, 99);
});

test("each model sort keeps unknown values last in both directions", () => {
  const a = { ...model("a"), outputPerMillion: 0, releaseDate: "2025-01-01", lastUpdated: "2026-12-01" };
  const b = { ...model("b"), outputPerMillion: 10, releaseDate: "2026-01-01", lastUpdated: "2026-11-01" };
  const unknown = { ...model("unknown"), outputPerMillion: NaN };
  for (const key of ["price", "release", "updated"]) {
    const ascending = key === "updated" ? [b, a] : [a, b];
    assert.deepEqual(sortModels([unknown, a, b], key + "-asc"), [...ascending, unknown]);
    assert.deepEqual(sortModels([unknown, b, a], key + "-desc"), [...ascending.reverse(), unknown]);
  }
});

test("gateway rows without a price can still sort by date and keep fast routing", () => {
  const fast = { ...model("provider/fast"), fast: true, releaseDate: "2026-05-01" };
  const priced = { ...model("provider/base"), outputPerMillion: 2, releaseDate: null };
  assert.deepEqual(sortModels([fast, priced], "price-desc"), [priced, fast]);
  assert.deepEqual(sortModels([priced, fast], "release-asc"), [fast, priced]);
  assert.equal(fast.fast, true);
});

test("prefixed Claude aliases resolve in another agent and in gateway settings", () => {
  const quote = (family, version, price, releaseDate) => ({
    id: "claude-" + family + "-" + version.replace(".", "-"),
    name: "Claude " + family + " " + version,
    inputPerMillion: 1, outputPerMillion: price, releaseDate, lastUpdated: "2026-12-10",
  });
  const catalog = {
    claude: [quote("fable", "5.1", 8, "2026-09-01"), quote("fable", "5.2", 9, "2026-10-01"),
      quote("sonnet", "5.6", 11, "2026-11-01"), quote("sonnet", "5.5", 10, "2026-10-01")],
    copilot: [{ ...quote("fable", "5.2", 12, null), lastUpdated: null }],
  };
  const models = ["claude-agent/fable", "claude-agent/sonnet", "github-copilot/claude-fable-5.2"].map(model);
  const provider = providerModels("opencode", "", [], [{agent: "opencode", models}], catalog);
  for (const rows of [provider.rows, models.map(row => gatewayMetadata(row, catalog))]) {
    assert.deepEqual(rows.map(row => row.id), models.map(row => row.id));
    assert.deepEqual(rows.map(row => row.outputPerMillion), [9, 11, 12]);
    assert.deepEqual(rows.map(row => row.releaseDate), ["2026-10-01", "2026-11-01", "2026-10-01"]);
    assert.ok(rows.every(row => row.lastUpdated === "2026-12-10"));
    assert.equal(rows[0].estimatedFrom, "Claude fable 5.2");
  }
  assert.equal(gatewayMetadata({...models[1], name: "Sonnet 5.5"}, catalog).outputPerMillion, 10);
  assert.equal(gatewayMetadata({...models[2], outputPerMillion: 0}, catalog).outputPerMillion, 0);
  assert.equal(gatewayMetadata(model("github-copilot/claude-fable-5.9"), catalog).outputPerMillion, undefined);
  assert.equal(gatewayMetadata(model("unknown/fable"), catalog).outputPerMillion, undefined);
});

test("Gemini orchestrators, Carbon, Copilot Astra and Fast Luna use provider metadata", () => {
  const quote = (id, price, date = "2026-09-01") => ({
    id, name: id.replaceAll("-", " "), inputPerMillion: 1, outputPerMillion: price,
    releaseDate: date, lastUpdated: "2026-12-01",
  });
  const catalog = {
    gemini: [quote("gemini-4-neon-high", 1), quote("gemini-4.0-pro-argon-preview", 2),
      quote("gemini-4-pro", 3), quote("gemini-4-carbon-preview", 4), quote("gemini-4-flash", 5, "2026-12-01")],
    codex: [quote("gpt-6-astra", 6), quote("gpt-6-luna", 7)],
    copilot: [{ ...quote("gpt-6-astra", 8), releaseDate: null, lastUpdated: null }],
  };
  const models = ["gemini-pro-orchestrator-argon", "gemini-4-carbon", "github-copilot/gpt-6-astra",
    "openai/gpt-6-luna-fast", "gemini-pro-orchestrator", "gemini-pro-orchestrator-neon"].map(model);
  const rows = providerModels("opencode", "", [], [{agent: "opencode", models}], catalog).rows;
  for (const result of [rows, models.map(row => gatewayMetadata(row, catalog))]) {
    assert.deepEqual(result.map(row => row.id), models.map(row => row.id));
    assert.deepEqual(result.map(row => row.outputPerMillion), [2, 4, 8, 7, 3, 1]);
    assert.ok(result.every(row => row.releaseDate === "2026-09-01" && row.lastUpdated === "2026-12-01"));
    assert.equal(result[3].estimatedFrom, "gpt 6 luna");
  }
  assert.equal(gatewayMetadata(models[2], {codex: catalog.codex}).outputPerMillion, 6);
  assert.equal(gatewayMetadata({...models[3], outputPerMillion: 0}, catalog).outputPerMillion, 0);
  assert.equal(gatewayMetadata(model("gemini-5-carbon"), catalog).outputPerMillion, undefined);
  assert.equal(gatewayMetadata(model("gemini-pro-orchestrator-unknown"), catalog).outputPerMillion, undefined);
  assert.equal(gatewayMetadata(models[2], {codex: [quote("gpt-6.3-astra", 11)]}).outputPerMillion, 11);
  assert.equal(gatewayMetadata(models[1], {gemini: [quote("gemini-4-carbon-image", 12)]}).outputPerMillion, undefined);
  assert.equal(gatewayMetadata({...models[4], name: "Gemini 4 Neon High"}, catalog).outputPerMillion, 1);
  catalog.codex.push(quote("gpt-6-luna-fast", 9));
  assert.equal(gatewayMetadata(models[3], catalog).outputPerMillion, 9);
});

test("reference providers enrich all nine aliases without exposing extra choices or paid free routes", () => {
  const quote = (id, outputPerMillion) => ({ id, name: id, inputPerMillion: 1, outputPerMillion,
    releaseDate: "2026-09-01", lastUpdated: "2026-10-01" });
  const catalog = {
    "@opencode": [{ ...quote("nemotron-3.5-super-vl-free", 0), inputPerMillion: 0 }],
    "@xiaomi": [quote("mimo-v2.6-flash", 3)],
    "@deepseek": [quote("deepseek-v4.1-flash", 4)],
    "@xai": [quote("grok-4.7", 7), quote("grok-4.6", 6)],
    "@cursor": [quote("composer-2.5", 8)],
    "@vercel": [quote("moonshotai/kimi-k2.7-code", 9)],
    "@zai": [quote("glm-5.3", 10)],
  };
  const models = ["opencode/nemotron-3.5-super-vl-free", "opencode/mimo-v2.6-flash-free",
    "opencode/deepseek-v4.1-flash-free", "grok-4.6", "grok-4.7", "composer-2.5",
    "kimi-k2.7-code", "glm-5p3", "deepseek-v41-flash-1017"].map(model);
  const agent = providerModels("antigravity", "", [], [{agent: "antigravity", models}], catalog);
  for (const rows of [agent.rows, models.map(row => gatewayMetadata(row, catalog))]) {
    assert.deepEqual(rows.map(row => row.id), models.map(row => row.id));
    assert.deepEqual(rows.map(row => row.outputPerMillion), [0, 0, 0, 6, 7, 8, 9, 10, 4]);
    assert.deepEqual(rows.slice(0, 3).map(row => row.inputPerMillion), [0, 0, 0]);
    assert.ok(rows.every(row => row.releaseDate === "2026-09-01" && row.lastUpdated === "2026-10-01"));
  }
  assert.equal(gatewayMetadata(model("grok-4.8"), catalog).outputPerMillion, undefined);
  assert.equal(gatewayMetadata(model("glm-5p4"), catalog).outputPerMillion, undefined);
  assert.equal(gatewayMetadata(model("deepseek-v41-pro-1017"), catalog).outputPerMillion, undefined);
  assert.equal(gatewayMetadata(model("mimo-v2.6-flash"), catalog).outputPerMillion, 3);
  assert.equal(gatewayMetadata({ ...models[0], inputPerMillion: 1 }, catalog).inputPerMillion, 1);
  assert.equal(tokenPrice(0), "$0");
  assert.equal(tokenPrice(100), "$100");
});

test("OpenCode free and named models, Composer version aliases, Muse and Gemini Preview", () => {
  const quote = (id, price = 2) => ({ id, name: id, inputPerMillion: price, outputPerMillion: price,
    releaseDate: "2026-09-01", lastUpdated: "2026-10-01" });
  const catalog = {
    "@opencode": [quote("big-pickle", 0), quote("flint-v1.1-free", 0)],
    "@cursor": [{ ...quote("composer-v2.5", NaN), lastUpdated: null }],
    "@partner": [{ ...quote("private-id"), name: "Cursor Composer 2.5" },
      quote("muse/muse-ember-1.1"), quote("muse-wonder-1"), quote("hy4-flash")],
    "@google": [quote("gemini-3.1-pro-preview-customtools", 9), quote("gemini-3.1-pro-preview")],
  };
  const models = ["opencode/muse-ember-1.1-free", "opencode/flint-v1.1-free", "opencode/hy4-flash-free",
    "opencode/big-pickle", "composer-2.5", "muse-wonder-1.0", "gemini-3.1-pro", "muse-ember-1.1"].map(model);
  const agent = providerModels("antigravity", "", [], [{agent: "antigravity", models}], catalog);
  for (const rows of [agent.rows, models.map(row => gatewayMetadata(row, catalog))]) {
    assert.deepEqual(rows.map(row => row.id), models.map(row => row.id));
    assert.deepEqual(rows.map(row => row.outputPerMillion), [0, 0, 0, 0, 2, 2, 2, 2]);
    assert.ok(rows.every(row => row.releaseDate === "2026-09-01" && row.lastUpdated === "2026-10-01"));
    assert.equal(rows[6].estimatedFrom, "gemini-3.1-pro-preview");
  }
  assert.equal(gatewayMetadata(model("composer-2.6"), catalog).outputPerMillion, undefined);
  assert.equal(gatewayMetadata(model("gemini-3.2-pro"), catalog).outputPerMillion, undefined);
  assert.equal(gatewayMetadata(model("muse-ember-1.2"), catalog).outputPerMillion, undefined);
});

test("Antigravity Settings and chat keep current IDs when a session still lists thinking suffixes", () => {
  const advertised = [
    { agent: "antigravity", session: "old", models: [{ id: "gemini-helium-high", name: "Gemini Helium (High)" }, { id: "gemini-helium-low", name: "Gemini Helium (Low)" }] },
    { agent: "antigravity", session: "ce-ade-models", models: [{ id: "gemini-helium", name: "Gemini Helium" }, { id: "gemini-4-neon", name: "Gemini Neon" }] },
  ];
  assert.deepEqual(advertisedModelsFor(advertised, "antigravity")?.map((row) => row.id), ["gemini-helium", "gemini-4-neon"]);
  const provider = providerModels("antigravity", "gemini-helium-high", [], advertised);
  const choices = composerModels(provider, ["gemini-helium-low"]);
  assert.deepEqual(choices.catalog.map((row) => row.id), ["gemini-helium", "gemini-4-neon"]);
  assert.equal(provider.defaultModelId, "gemini-helium");
  assert.equal(choices.resolve("gemini-helium"), "gemini-helium");
  assert.equal(choices.resolve("gemini-helium-high"), "gemini-helium");
  assert.equal(choices.resolve("gemini-4-neon-high"), "gemini-4-neon");
  assert.equal(antigravityEffort("gemini-helium-high"), "high");
  assert.equal(composerModels(providerModels("custom", "foo-high", [], [{ agent: "custom", models: [model("foo"), model("foo-high")] }])).resolve("foo-high"), "foo-high");
});

test("an older Antigravity list that only has suffixed IDs stays unchanged", () => {
  const advertised = [{ agent: "antigravity", session: "ce-ade-models", models: [{ id: "gemini-helium-high", name: "Gemini Helium (High)" }] }];
  assert.deepEqual(advertisedModelsFor(advertised, "antigravity")?.map((row) => row.id), ["gemini-helium-high"]);
  assert.equal(composerModels(providerModels("antigravity", "gemini-helium-high", [], advertised)).resolve("gemini-helium-high"), "gemini-helium-high");
});

test("thinking choices follow the levels each provider model advertised", () => {
  const advertised = [
    { agent: "codex", session: "ce-ade-models", cwd: "", models: [
      { id: "gpt-6.3-astra", name: "Astra", efforts: ["low", "high"] },
      { id: "gpt-6.1-terra", name: "Terra", efforts: [] },
    ] },
    { agent: "claude", session: "chat", models: [
      { id: "opus", name: "Opus", efforts: ["low", "medium", "high", "max"] },
      { id: "haiku", name: "Haiku" },
    ] },
    { agent: "pi", session: "ce-ade-models", cwd: "", models: [
      { id: "openai/gpt", name: "GPT", efforts: ["off", "x-high"] },
    ] },
  ];
  assert.deepEqual(offeredThinking(advertised, "codex", "gpt-6.3-astra"), ["low", "high"]);
  assert.deepEqual(offeredThinking(advertised, "codex", "gpt-6.1-terra"), []);
  assert.equal(offeredThinking(advertised, "codex", "missing"), null);
  assert.equal(offeredThinking(null, "codex", "gpt-6.3-astra"), null);
  assert.deepEqual(offeredThinking(advertised, "claude", "opus"), ["low", "medium", "high", "max"]);
  assert.equal(offeredThinking(advertised, "claude", "haiku"), null);
  assert.equal(offeredThinking(advertised, "claude", ""), null);
  assert.deepEqual(offeredThinking(advertised, "pi", "openai/gpt"), ["none", "xhigh"]);
  assert.equal(clampThinking("max", ["low", "high"]), null);
  assert.equal(clampThinking("high", ["low", "high"]), "high");
  assert.equal(clampThinking("max", null), "max");
});

test("a later catalog can supply thinking levels an earlier chat omitted", () => {
  const advertised = [
    { agent: "grok-build", session: "chat", models: [{ id: "grok-4.6", name: "Grok 4.6" }] },
    { agent: "grok-build", session: "ce-ade-models", cwd: "", models: [
      { id: "grok-4.6", name: "Grok 4.6", efforts: ["low", "medium", "high", "xhigh"] },
      { id: "composer-2.5", name: "Composer 2.5", efforts: [] },
    ] },
  ];
  assert.deepEqual(offeredThinking(advertised, "grok-build", "grok-4.6"), ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(offeredThinking(advertised, "grok-build", "composer-2.5"), []);
  assert.equal(clampThinking("max", offeredThinking(advertised, "grok-build", "grok-4.6")), null);
});

test("the runtime offers every known provider, including a custom agent", () => {
  const known = ["codex", "claude", "my-agent", "grok-build"];
  assert.deepEqual(runtimeAgents(known), known);
});

test("Gemini CLI, Cursor and OpenClaw are not built in", () => {
  for (const name of ["gemini", "cursor", "openclaw"]) assert.equal(BUILTIN_AGENTS.includes(name), false);
});

test("the built-in list matches the one Rust uses", async () => {
  const { readFile } = await import("node:fs/promises");
  const rust = await readFile(new URL("../../../src-tauri/src/agents.rs", import.meta.url), "utf8");
  const [, list] = rust.match(/pub const BUILTIN_AGENTS: &\[&str\] = &\[([^\]]+)\]/);
  assert.deepEqual([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]), BUILTIN_AGENTS);
});

test("reordering the shown providers leaves the hidden ones in place", () => {
  const all = orderAgents(["codex", "copilot", "claude", "pi"], []);
  assert.deepEqual(reorderShown(all, ["claude", "codex"]), ["claude", "copilot", "codex", "pi"]);
});

test("the ce-ade daemon list matches the one Rust uses", async () => {
  const { readFile } = await import("node:fs/promises");
  const rust = await readFile(new URL("../../../src-tauri/src/agents/host.rs", import.meta.url), "utf8");
  const [, list] = rust.match(/const AGENTS: &\[&str\] = &\[([^\]]+)\]/);
  assert.deepEqual([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]), [...DAEMON_AGENTS]);
});
