import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

async function loadContinue() {
  const source = await readFile(new URL("./agent-continue.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const mentions = {
    formatChatTranscript(items) {
      return items.filter(item => item.kind === "user" || item.kind === "message")
        .map(item => `${item.kind === "user" ? "User" : "Assistant"}:\n${item.text}`)
        .join("\n\n");
    },
  };
  const models = {
    selectableAgents(known, enabled, order) {
      const unique = [...new Set(known)];
      const ranked = order?.length
        ? [...unique].sort((a, b) => {
          const rank = name => {
            const index = order.findIndex(item => item === name);
            return index < 0 ? Number.MAX_SAFE_INTEGER : index;
          };
          return rank(a) - rank(b);
        })
        : unique;
      return enabled == null ? ranked : ranked.filter(name => enabled.includes(name));
    },
  };
  runInNewContext(outputText, {
    exports,
    require: id => id === "./agent-mentions" ? mentions : id === "./agent-models" ? models : {},
  });
  return exports;
}

test("usage exhaustion matches quota and rate-limit failures", async () => {
  const { isUsageExhausted } = await loadContinue();
  assert.equal(isUsageExhausted("quota exceeded"), true);
  assert.equal(isUsageExhausted("Provider rate limit 429"), true);
  assert.equal(isUsageExhausted("You have hit your usage limit"), true);
  assert.equal(isUsageExhausted("context window exceeded"), false);
  assert.equal(isUsageExhausted("permission denied"), false);
  assert.equal(isUsageExhausted(""), false);
});

test("auto continue follows Settings provider order and skips tried agents", async () => {
  const { nextContinueAgent } = await loadContinue();
  const known = ["codex", "claude", "pi", "grok-build"];
  assert.equal(nextContinueAgent("codex", known, null, ["claude", "codex", "pi"]), "pi");
  assert.equal(nextContinueAgent("pi", known, ["codex", "claude", "pi"], ["claude", "codex", "pi"]), "claude");
  assert.equal(nextContinueAgent("claude", known, ["claude", "pi"], ["claude", "pi"], ["pi"]), null);
  assert.equal(nextContinueAgent("codex", known, ["codex"], ["codex", "claude"]), null);
});

test("continued chats keep the prior user and assistant text", async () => {
  const { conversationContext, hasConversation } = await loadContinue();
  const session = {
    continuedContext: "User:\nstart",
    items: [{ kind: "user", text: "keep going" }, { kind: "message", text: "working" }, { kind: "tool" }],
  };
  assert.equal(hasConversation(session), true);
  assert.match(conversationContext(session), /User:\nstart/);
  assert.match(conversationContext(session), /Assistant:\nworking/);
  assert.equal(hasConversation({ items: [] }), false);
});
