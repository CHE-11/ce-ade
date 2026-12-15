import test from "node:test";
import assert from "node:assert/strict";
import { chatLabel } from "./agent-summary.ts";

test("chatLabel puts the custom title on the left before requestSummary", () => {
  assert.equal(
    chatLabel({
      title: "Auth fix",
      requestSummary: "Fix the bug where users cannot log in on Safari",
      name: "main",
    }),
    "Auth fix · Fix the bug where users cannot log in on Safari",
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
