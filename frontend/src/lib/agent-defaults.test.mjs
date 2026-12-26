import assert from "node:assert/strict";
import test from "node:test";
import {
  agentSettingsWithDefaultModel,
  agentSettingsWithDefaultProvider,
  agentSettingsWithModelThinking,
  agentSettingsWithProviderThinking,
  defaultChoiceMenuLabel,
  defaultThinkingMenuLabel,
} from "./agent-defaults.ts";

const base = {
  defaultAgent: "codex",
  models: { codex: "gpt-old", claude: "opus" },
  thinking: { codex: "low" },
  modelThinking: { codex: { "gpt-old": "medium" } },
};

test("default provider, model, and thinking patches keep the other saved choices", () => {
  assert.equal(agentSettingsWithDefaultProvider(base, "claude").defaultAgent, "claude");
  assert.deepEqual(agentSettingsWithDefaultModel(base, "codex", "gpt-new").models, { codex: "gpt-new", claude: "opus" });
  assert.deepEqual(agentSettingsWithProviderThinking(base, "codex", "high").thinking, { codex: "high" });
  assert.deepEqual(agentSettingsWithModelThinking(base, "codex", "gpt-new", "max").modelThinking, {
    codex: { "gpt-old": "medium", "gpt-new": "max" },
  });
});

test("default menu labels name the choice being saved", () => {
  assert.equal(defaultChoiceMenuLabel("Grok Build"), "Set Default to Grok Build");
  assert.equal(defaultChoiceMenuLabel("Default"), "Set Default to Default");
  assert.equal(defaultThinkingMenuLabel("Medium", "Provider"), "Set Default to Medium for Provider");
  assert.equal(defaultThinkingMenuLabel("Medium", "Model"), "Set Default to Medium for Model");
});

test("clearing a thinking default removes only that saved level", () => {
  assert.deepEqual(agentSettingsWithProviderThinking(base, "codex", null).thinking, {});
  assert.deepEqual(agentSettingsWithModelThinking(base, "codex", "gpt-old", null).modelThinking, {});
  assert.equal(agentSettingsWithModelThinking(base, "codex", "  ", "high"), base);
});
