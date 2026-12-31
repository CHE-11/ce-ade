import { expect, test } from "vitest";
import { initialCatalog, simulate } from "../../src/app/demo/DemoShell";
import { demo } from "../../src/lib/demo";
import { demo as disabled } from "../../src/lib/no-demo";
import { permitted } from "../../src/lib/catalog";

test("archive removes only the confirmed idle chat with current access and segment", () => {
  const original = initialCatalog(demo());
  const created = simulate(original, {
    kind: "create", project: "ade", agent: "Codex", text: "Archive me",
  }, "new", 1);
  const archive = { kind: "archive", id: "new", segment: "new" } as const;
  expect(permitted({ ...created.access, archive: undefined }, archive)).toBe(false);
  expect(permitted(created.access, archive)).toBe(true);
  expect(simulate(created, { ...archive, segment: "old" }, "stale", 2)).toBe(created);
  expect(simulate(created, archive, "accepted", 3).chats).toEqual(original.chats);
  expect(created.chats).toHaveLength(original.chats.length + 1);
});

test("the fallback has no preview data", () => {
  expect(disabled()).toBeNull();
});

test("demo decisions and stops change only the local catalog", () => {
  const original = initialCatalog(demo());
  const approval = original.chats.find(c => c.actions[0]?.kind === "approval")!;
  const running = original.chats.find(c => c.stopTurn)!;
  expect(running.queue?.map(item => item.text)).toEqual([
    "Check the retry path after reconnect.",
    "Summarize any remaining event gaps.",
  ]);
  const decided = simulate(original, {
    kind: "decide", id: approval.id, action: approval.actions[0].id, choice: "once",
  }, "decision", 1);
  const stopped = simulate(decided, {
    kind: "stop", id: running.id, turn: running.stopTurn!,
  }, "stop", 2);
  expect(stopped.chats.find(c => c.id === approval.id)?.actions).toEqual([]);
  expect(stopped.chats.find(c => c.id === running.id)?.stopTurn).toBeUndefined();
  expect(stopped.chats.find(c => c.id === running.id)?.queue).toBeUndefined();
  expect(approval.actions).toHaveLength(1);
  expect(running.status).toBe("running");
});
test("demo Ask AI stores a review without clearing the approval", () => {
  const original = initialCatalog(demo());
  const approval = original.chats.find(c => c.actions[0]?.kind === "approval")!;
  expect(approval.actions[0].reason).toBe("Always Ask: sudo");
  const asked = simulate(original, {
    kind: "askApproval", id: approval.id, action: approval.actions[0].id, model: "demo-review",
  }, "review", 1);
  expect(asked.reviews?.review).toContain("Verdict");
  expect(asked.chats.find(c => c.id === approval.id)?.actions).toHaveLength(1);
});

test("phone follow-ups append to the running chat without interrupting it", () => {
  const original = initialCatalog(demo());
  const running = original.chats.find(c => c.id === "2")!;
  expect(original.canQueue).toBe(true);
  const next = simulate(original, { kind: "send", id: running.id, queue: true, text: "Follow up" }, "q3", 3);
  const chat = next.chats.find(c => c.id === running.id)!;
  expect(chat.status).toBe("running");
  expect(chat.stopTurn).toBe(running.stopTurn);
  expect(chat.messages).toEqual(running.messages);
  expect(chat.queue).toEqual([...running.queue!, { id: "q3", text: "Follow up", provider: null }]);
});

test("demo queue cancel and send now change only that queued item", () => {
  const original = initialCatalog(demo());
  const running = original.chats.find(c => c.id === "2")!;
  const cancel = { kind: "queue", id: "2", segment: "2", item: "queued-1", action: "cancel" } as const;
  const send = { kind: "queue", id: "2", segment: "2", item: "queued-2", action: "send" } as const;
  expect(permitted({ ...original.access, send: false }, cancel)).toBe(false);
  expect(simulate(original, { ...cancel, segment: "old" }, "stale", 1)).toBe(original);
  expect(simulate(original, { ...cancel, item: "missing" }, "gone", 2)).toBe(original);
  const cancelled = simulate(original, cancel, "cancel", 3);
  expect(cancelled.chats.find(c => c.id === "2")?.queue?.map(item => item.id)).toEqual(["queued-2"]);
  expect(cancelled.chats.find(c => c.id === "2")?.status).toBe("running");
  const sent = simulate(cancelled, send, "send", 4);
  const chat = sent.chats.find(c => c.id === "2")!;
  expect(chat.queue).toBeUndefined();
  expect(chat.stopTurn).toBeUndefined();
  expect(chat.messages?.slice(-2)).toEqual([
    { role: "You", text: "Summarize any remaining event gaps." },
    { role: chat.agent, text: "Demo reply · Your message stayed on this page." },
  ]);
  expect(original.chats.find(c => c.id === "2")?.queue).toHaveLength(2);
});

test("reading a finished chat marks it viewed", () => {
  const original = initialCatalog(demo());
  const finished = { ...original.chats[0], id: "finished", status: "attention", actions: [] };
  original.chats.push(finished);
  const viewed = simulate(original, { kind: "read", id: "finished", limit: 60 }, "read", 1);
  expect(viewed.chats.find(c => c.id === "finished")?.status).toBe("done");
  expect(original.chats.find(c => c.id === "finished")?.status).toBe("attention");
  const waiting = original.chats.find(c => c.actions.length)!;
  expect(simulate(original, { kind: "read", id: waiting.id, limit: 60 }, "wait", 2)).toBe(original);
  const failed = { ...finished, id: "failed", status: "failure" };
  original.chats.push(failed);
  expect(simulate(original, { kind: "read", id: "failed", limit: 60 }, "fail", 3)).toBe(original);
});

test("demo createProject adds a named project and records the receipt", () => {
  const original = initialCatalog(demo());
  expect(original.canCreateProject).toBe(true);
  expect(simulate(original, { kind: "createProject", name: "   " }, "blank", 1)).toBe(original);
  const created = simulate(original, { kind: "createProject", name: "notes" }, "project", 2);
  expect(created.results.project).toBe("demo-project-project");
  expect(created.projects[0]).toMatchObject({ id: "demo-project-project", name: "notes" });
  expect(created.projects[0].agents).toEqual(original.providers?.map((provider) => provider.id));
  expect(original.projects.some((project) => project.id === "demo-project-project")).toBe(false);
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
