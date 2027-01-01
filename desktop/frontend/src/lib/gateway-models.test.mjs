import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyFilters, gatewayRow, groupModels, modelHq, nextGatewaySort, updateDisabledModels,
} from "./gateway-models.ts";
import { chatTabSelection, chosenAiChatModel, shownAiChatModels } from "./ai-chat-models.ts";
import { modelIgnore } from "./agent-models.ts";

const rows = [
  { id: "openai/a", name: "Alpha", regions: ["us", "eu"], noTraining: "all", zdr: "some",
    tags: ["vision", "reasoning"], outputPerMillion: 0.25, releaseDate: "2025-01-01" },
  { id: "openai/b", name: "Beta", regions: ["us"], noTraining: "all", zdr: "none",
    tags: ["vision"], outputPerMillion: 0.1, releaseDate: "2026-01-01" },
  { id: "other/c", name: "Gamma", provider: "mistral" },
  { id: "custom/model", name: "Custom" },
].map(gatewayRow);
const hidden = new Set(["openai/b", "other/c"]);
const ids = (filters, sort = null) => groupModels(rows, hidden, { ...emptyFilters, ...filters }, [], sort)
  .flatMap(([, models]) => models.map(model => model.id));

test("Model Ignore filters Gateway providers and names separately from agent globs and manual visibility", () => {
  const settings = { models: { vercel: "openai/a" }, modelIgnore: "Alpha\nmistral/*", hiddenModels: { vercel: ["openai/b"] } };
  const ignored = modelIgnore(settings.modelIgnore, "vercel", rows);
  assert.deepEqual(shownAiChatModels(rows, settings.hiddenModels.vercel, ignored).map(row => row.id), ["custom/model"]);
  assert.equal(chatTabSelection(settings, rows, {}, undefined, ignored).model, "custom/model");
  assert.equal(chatTabSelection(settings, rows, {}, "openai/a", ignored).model, "");
  assert.equal(chatTabSelection(settings, rows, { model: "mistral/custom" }, undefined, ignored).model, "");
  assert.equal(chatTabSelection(settings, rows, { model: "other/custom" }, undefined, ignored).model, "other/custom");
  assert.equal(chosenAiChatModel([], [], "openai/a", modelIgnore("*", "vercel")), "");
  assert.equal(modelIgnore("pi/*", "vercel", rows)("openai/a"), false);
  assert.equal(modelIgnore("", "pi", rows)("other/c"), false);
});

test("Gateway filters combine provider, location, availability, coverage and all capabilities", () => {
  const filters = {
    query: "United States", provider: ["openai"], hq: ["USA"], region: ["eu", "jp"],
    noTraining: ["all"], zdr: ["some"], capability: ["vision", "reasoning"], status: ["enabled"],
  };
  assert.deepEqual(ids(filters), ["openai/a"]);
  for (const [key, value] of Object.entries({
    hq: ["Unknown"], provider: ["mistral"], region: ["jp"], noTraining: ["none"],
    zdr: ["none"], capability: ["vision", "missing"], status: ["disabled"],
  })) assert.deepEqual(ids({ ...filters, [key]: value }), []);
  assert.deepEqual(ids({ query: "beta", status: ["disabled"] }), ["openai/b"]);
  assert.deepEqual(ids({ provider: ["mistral"] }), ["other/c"]);
  assert.equal(modelHq("custom"), "Unknown");
  assert.deepEqual(ids({ noTraining: ["none"] }), []);
});

test("grouping and three-state sorting keep missing prices and dates last", () => {
  const groups = groupModels(rows, hidden, emptyFilters, ["hq", "provider"]);
  assert.deepEqual(groups.map(([key]) => key), ["France / mistral", "Unknown / custom", "USA / openai"]);
  const asc = nextGatewaySort(null, "price");
  const desc = nextGatewaySort(asc, "price");
  assert.deepEqual(ids({}, asc), ["openai/b", "openai/a", "other/c", "custom/model"]);
  assert.deepEqual(ids({}, desc), ["openai/a", "openai/b", "other/c", "custom/model"]);
  assert.deepEqual(ids({}, nextGatewaySort(desc, "release")), ["openai/a", "openai/b", "other/c", "custom/model"]);
  assert.equal(nextGatewaySort(desc, "price"), null);
});

test("filtered changes preserve the default, unrelated disabled IDs and the source catalog", () => {
  const matches = ids({ provider: ["openai"] });
  const enabled = updateDisabledModels(hidden, matches, true, "openai/a");
  assert.deepEqual(enabled, ["other/c"]);
  const disabled = updateDisabledModels(new Set(enabled), matches, false, "openai/a");
  assert.deepEqual(shownAiChatModels(rows, disabled).map(row => row.id), ["openai/a", "custom/model"]);
  assert.deepEqual([...hidden], ["openai/b", "other/c"]);
  assert.equal(chosenAiChatModel(rows, rows.map(row => row.id), ""), "");
  assert.equal(chosenAiChatModel([], disabled, "openai/b"), "");
  assert.equal(chosenAiChatModel([], disabled, "custom/legacy"), "custom/legacy");
  assert.equal(chosenAiChatModel(rows, disabled, "openai/b"), "openai/a");
});
