import test from "node:test";
import assert from "node:assert/strict";
import { chatLabel, createTitleRequests, requestSummary } from "./agent-summary.ts";

test("late start titles cannot replace completed titles or affect another chat", async () => {
  const requests = createTitleRequests();
  const saved = [];
  const save = title => saved.push(title);
  const start = Promise.withResolvers();
  const first = requests.run("a", start.promise, save);
  await requests.run("b", Promise.resolve("Editor shortcuts"), save);
  await requests.run("a", Promise.resolve("Chat names fixed"), save);
  start.resolve("Investigate chat names");
  await first;
  assert.deepEqual(saved, ["Editor shortcuts", "Chat names fixed"]);
});

test("temporary labels stay short and never show injected security guidance", () => {
  assert.equal(requestSummary("Fix chat naming in the projects tree"), "Fix chat naming in the");
  const wrapped = "<!-- ce-ade-security --> Security mode: Read and edit";
  assert.equal(requestSummary(wrapped), "");
  assert.equal(chatLabel({ requestSummary: wrapped, name: "chat-2" }), "chat-2");
});

test("chatLabel keeps the custom title when the latest request changes", () => {
  assert.equal(
    chatLabel({
      title: "Auth fix",
      requestSummary: "Fix the bug where users cannot log in on Safari",
      name: "main",
    }),
    "Auth fix",
  );
});

test("chatLabel avoids duplicating identical title and summary and falls back cleanly", () => {
  assert.equal(
    chatLabel({ title: "Same name", requestSummary: "Same name", name: "main" }),
    "Same name",
  );
  assert.equal(
    chatLabel({ title: "   ", requestSummary: "First prompt", name: "main" }),
    "First prompt",
  );
  assert.equal(
    chatLabel({ title: null, requestSummary: null, name: "feature-chat" }),
    "feature-chat",
  );
  assert.equal(chatLabel({ title: null, requestSummary: null, name: null }), "Chat");
});
