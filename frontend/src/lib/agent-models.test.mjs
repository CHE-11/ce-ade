import assert from "node:assert/strict";
import test from "node:test";
import { composerModels, providerModels } from "./agent-models.ts";

const model = id => ({ id, name: id });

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
