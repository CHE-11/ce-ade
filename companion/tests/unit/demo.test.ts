import { expect, test } from "vitest";
import { initialCatalog, simulate } from "../../src/app/demo/DemoShell";
import { demo } from "../../src/lib/demo";
import { demo as disabled } from "../../src/lib/no-demo";

test("the fallback has no preview data", () => {
  expect(disabled()).toBeNull();
});

test("demo decisions and stops change only the local catalog", () => {
  const original = initialCatalog(demo());
  const approval = original.chats.find(c => c.actions[0]?.kind === "approval")!;
  const running = original.chats.find(c => c.stopTurn)!;
  const decided = simulate(original, {
    kind: "decide", id: approval.id, action: approval.actions[0].id, choice: "once",
  }, "decision", 1);
  const stopped = simulate(decided, {
    kind: "stop", id: running.id, turn: running.stopTurn!,
  }, "stop", 2);
  expect(stopped.chats.find(c => c.id === approval.id)?.actions).toEqual([]);
  expect(stopped.chats.find(c => c.id === running.id)?.stopTurn).toBeUndefined();
  expect(approval.actions).toHaveLength(1);
  expect(running.status).toBe("running");
});

test("new chat receipts open a conversation that accepts follow-ups", () => {
  const created = simulate(initialCatalog(demo()), {
    kind: "create", project: "ade", agent: "Codex", text: "Check navigation",
  }, "receipt", 1);
  const id = created.results.receipt;
  const sent = simulate(created, { kind: "send", id, text: "Try again" }, "reply", 2);
  const chat = sent.chats.find(c => c.id === id);
  expect(chat?.messages?.filter(m => m.role === "You").map(m => m.text))
    .toEqual(["Check navigation", "Try again"]);
});
