import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogMatchesAgentModel,
  catalogModelKeys,
  DEFAULT_MODELS_QUERY,
  enabledCatalogIds,
  filterModels,
  formatPrice,
  groupModelsByLab,
  matchCatalogAgentModels,
  parseModelsDevCatalog,
  sortModels,
  visibleModels,
} from "./models-catalog.ts";

const catalog = {
  models: {
    "anthropic/claude-opus-5-6": {
      id: "anthropic/claude-opus-5-6",
      name: "Claude Opus 5.6",
      description: "Flagship Claude model",
      family: "claude-opus",
      reasoning: true,
      tool_call: true,
      temperature: false,
      release_date: "2026-12-21",
      last_updated: "2026-12-21",
      modalities: { input: ["text", "image"] },
      open_weights: false,
      limit: { context: 1000000, output: 128000 },
    },
    "tencent/hy4.1-flash": {
      id: "tencent/hy4.1-flash",
      name: "Hy4.1 flash",
      description: "Open Tencent model",
      family: "hy-flash",
      reasoning: true,
      tool_call: true,
      temperature: true,
      release_date: "2026-12-24",
      last_updated: "2026-12-24",
      modalities: { input: ["text", "image"] },
      open_weights: true,
      limit: { context: 1048576, output: 65536 },
      weights: [{ label: "Hugging Face", url: "https://huggingface.co/tencent/Hy4.1-flash" }],
    },
  },
  providers: {
    anthropic: {
      name: "Anthropic",
      models: {
        "claude-opus-5-6": {
          id: "claude-opus-5-6",
          canonical_model_id: "anthropic/claude-opus-5-6",
          structured_output: true,
          cost: { input: 4, output: 20 },
        },
      },
    },
    openrouter: {
      name: "OpenRouter",
      models: {
        "anthropic/claude-opus-5.6": {
          id: "anthropic/claude-opus-5.6",
          canonical_model_id: "anthropic/claude-opus-5-6",
          cost: { input: 1.97, output: 9.81 },
        },
        "tencent/hy4.1-flash": {
          id: "tencent/hy4.1-flash",
          canonical_model_id: "tencent/hy4.1-flash",
          cost: { input: 0.035, output: 0.1405 },
        },
      },
    },
  },
};

test("catalog rows use lab names, unique providers, and the lowest prices", () => {
  const { models } = parseModelsDevCatalog(catalog);
  assert.equal(models.length, 2);
  const opus = models.find((model) => model.id === "anthropic/claude-opus-5-6");
  const hy = models.find((model) => model.id === "tencent/hy4.1-flash");
  assert.equal(opus.lab, "Anthropic");
  assert.equal(opus.providers, 2);
  assert.equal(opus.inputPrice, 1.97);
  assert.equal(opus.outputPrice, 9.81);
  assert.equal(opus.structured, true);
  assert.equal(hy.lab, "Tencent");
  assert.equal(hy.openWeights, true);
  assert.equal(hy.weightsUrl, "https://huggingface.co/tencent/Hy4.1-flash");
  assert.equal(formatPrice(hy.inputPrice, hy.outputPrice), "$0.035 / $0.1405");
});

test("search, enabled, and capability filters shrink the table", () => {
  const { models } = parseModelsDevCatalog(catalog);
  const enabled = enabledCatalogIds(models, [{ id: "claude-opus-5-6", name: "Claude Opus 5.6" }]);
  assert.deepEqual([...enabled], ["anthropic/claude-opus-5-6"]);
  assert.deepEqual(filterModels(models, { ...DEFAULT_MODELS_QUERY, search: "opus" }, enabled).map((model) => model.id), ["anthropic/claude-opus-5-6"]);
  assert.deepEqual(filterModels(models, { ...DEFAULT_MODELS_QUERY, enabled: "disabled" }, enabled).map((model) => model.id), ["tencent/hy4.1-flash"]);
  assert.deepEqual(filterModels(models, { ...DEFAULT_MODELS_QUERY, enabled: "enabled" }, enabled).map((model) => model.id), ["anthropic/claude-opus-5-6"]);
  assert.deepEqual(filterModels(models, { ...DEFAULT_MODELS_QUERY, weights: "open" }, enabled).map((model) => model.id), ["tencent/hy4.1-flash"]);
  assert.deepEqual(filterModels(models, { ...DEFAULT_MODELS_QUERY, lab: "anthropic", temperature: "no" }, enabled).map((model) => model.id), ["anthropic/claude-opus-5-6"]);
});

test("sorting keeps newest models first by default", () => {
  const { models } = parseModelsDevCatalog(catalog);
  const enabled = new Set(models.map((model) => model.id));
  const sorted = sortModels(models, DEFAULT_MODELS_QUERY, enabled);
  assert.deepEqual(sorted.map((model) => model.id), ["tencent/hy4.1-flash", "anthropic/claude-opus-5-6"]);
  const visible = visibleModels(models, { ...DEFAULT_MODELS_QUERY, sort: "price", direction: "asc" }, enabled);
  assert.deepEqual(visible.map((model) => model.id), ["tencent/hy4.1-flash", "anthropic/claude-opus-5-6"]);
});

test("group by lab keeps each lab together", () => {
  const { models } = parseModelsDevCatalog(catalog);
  const groups = groupModelsByLab(models);
  assert.deepEqual(groups.map((group) => group.id), ["anthropic", "tencent"]);
  assert.equal(groups[0].models[0].id, "anthropic/claude-opus-5-6");
});

test("matchCatalogAgentModels matches catalogMatchesAgentModel order and invalidates changed offers", () => {
  const { models } = parseModelsDevCatalog(catalog);
  const agentModels = [
    { agent: "claude", id: "claude-opus-5-6", name: "Claude Opus 5.6", hidden: false },
    { agent: "openrouter", id: "anthropic/claude-opus-5.6", name: "Opus 5.6", hidden: true },
    { agent: "other", id: "hy4.1-flash", name: "HY 4.1 Flash", hidden: false },
    { agent: "dup", id: "CLAUDE-OPUS-5-6", name: "Claude Opus 5.6", hidden: false },
  ];
  const indexed = matchCatalogAgentModels(models, agentModels);
  for (const model of models) {
    const expected = agentModels.filter((row) => catalogMatchesAgentModel(model, row));
    assert.deepEqual(indexed.get(model.id) ?? [], expected);
  }
  const secondPass = matchCatalogAgentModels(models, agentModels);
  assert.deepEqual(secondPass.get("anthropic/claude-opus-5-6"), indexed.get("anthropic/claude-opus-5-6"));

  const mutableModel = {
    id: "lab/alpha",
    name: "Alpha",
    offers: [{ provider: "p1", providerName: "P1", modelId: "alias-one", inputPrice: null, outputPrice: null }],
  };
  assert.ok(catalogModelKeys(mutableModel).has("alias-one"));
  mutableModel.offers = [{ provider: "p2", providerName: "P2", modelId: "alias-two", inputPrice: null, outputPrice: null }];
  const refreshed = catalogModelKeys(mutableModel);
  assert.equal(refreshed.has("alias-one"), false);
  assert.equal(refreshed.has("alias-two"), true);
});

test("indexed matching and search stay fast on a 750-model catalog with 220 agent models", () => {
  const largeModels = Array.from({ length: 750 }, (_, index) => {
    const labId = `lab-${index % 25}`;
    const name = index % 5 === 0 ? `Claude Model ${index}` : `Synth Model ${index}`;
    const id = `${labId}/model-${index}`;
    return {
      id,
      name,
      description: `Synthetic catalog entry ${index}`,
      family: `family-${index % 10}`,
      labId,
      lab: `Lab ${index % 25}`,
      providers: 20,
      context: 128000,
      outputLimit: 16384,
      input: ["text", "image"],
      reasoning: index % 2 === 0,
      toolCall: true,
      structured: true,
      temperature: true,
      openWeights: index % 3 === 0,
      weightsUrl: null,
      inputPrice: 1,
      outputPrice: 2,
      releaseDate: "2026-12-01",
      lastUpdated: "2026-12-20",
      offers: Array.from({ length: 20 }, (__, offerIndex) => ({
        provider: `provider-${offerIndex}`,
        providerName: `Provider ${offerIndex}`,
        modelId: `provider-${offerIndex}/model-${index}-v${offerIndex}`,
        inputPrice: 1 + offerIndex * 0.1,
        outputPrice: 2 + offerIndex * 0.1,
      })),
    };
  });
  const largeAgentModels = Array.from({ length: 220 }, (_, index) => ({
    agent: `agent-${index % 5}`,
    id: `model-${index * 3}`,
    name: `Synth Model ${index * 3}`,
    hidden: index % 4 === 0,
  }));

  // Warm caches once before measuring repeated renders/queries.
  const firstMatch = matchCatalogAgentModels(largeModels, largeAgentModels);
  const firstEnabled = enabledCatalogIds(largeModels, largeAgentModels.filter((row) => !row.hidden));
  visibleModels(largeModels, { ...DEFAULT_MODELS_QUERY, search: "claude" }, firstEnabled);
  assert.ok(firstMatch.size > 0);
  assert.ok(firstEnabled.size > 0);

  const started = performance.now();
  for (let pass = 0; pass < 3; pass += 1) {
    const matched = matchCatalogAgentModels(largeModels, largeAgentModels);
    const enabled = enabledCatalogIds(largeModels, largeAgentModels.filter((row) => !row.hidden));
    const shown = visibleModels(largeModels, { ...DEFAULT_MODELS_QUERY, search: "claude" }, enabled);
    assert.equal(matched.size, firstMatch.size);
    assert.equal(enabled.size, firstEnabled.size);
    assert.equal(shown.length, 150);
  }
  const elapsedPerPassMs = (performance.now() - started) / 3;
  assert.ok(elapsedPerPassMs < 150, `Expected <150ms per pass, got ${elapsedPerPassMs.toFixed(2)}ms`);
});
