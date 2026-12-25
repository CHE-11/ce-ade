import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MODELS_QUERY,
  enabledCatalogIds,
  filterModels,
  formatPrice,
  groupModelsByLab,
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
