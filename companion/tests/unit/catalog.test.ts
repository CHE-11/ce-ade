import { expect, it } from "vitest";
import { needsAttention, permitted, type Chat } from "../../src/lib/catalog";
import { desktops } from "../../src/components/CompanionShell";
import type { Feed } from "../../src/lib/hosted";

it("keeps unfinished chats and counts a conversation with two actions once", () => {
  const chats = ["done", "idle", "cancelled", "running", "attention", "failure"].map(
    (status) => ({ status, actions: [] }) as unknown as Chat,
  );
  chats.push({
    ...chats[0],
    actions: [
      { id: "1", kind: "approval", title: "Run", body: "" },
      { id: "2", kind: "plan", title: "Review", body: "" },
    ],
  });
  expect(chats.filter(needsAttention).map((c) => c.status)).toEqual([
    "running",
    "attention",
    "failure",
    "done",
  ]);
  expect(chats.filter((c) => needsAttention(c) && c.actions.length)).toHaveLength(1);
});
it("keeps creation, sending and approval permissions independent", () => {
  const access = { create: false, send: true, decide: false };
  expect(permitted(access, { kind: "read", id: "x", limit: 60 })).toBe(true);
  expect(permitted(access, { kind: "create", agent: "a", project: "p", text: "hello" })).toBe(false);
  expect(permitted(access, { kind: "send", id: "x", text: "hello" })).toBe(true);
  expect(permitted(access, { kind: "decide", id: "x", action: "y", choice: "once" })).toBe(false);
});
it("displays the latest catalog per desktop alongside legacy threads", () => {
  const threads = [
    ["one", 1],
    ["two", 1],
    ["one", 2],
    ["two", 0],
  ].map(([device, seen]) => ({
    device,
    thread: String(seen),
    catalog: seen ? { version: 2, seen } : undefined,
  }));
  expect(desktops({ threads } as Feed).map((d) => [d.device, d.thread])).toEqual([
    ["two", "1"],
    ["one", "2"],
    ["two", "0"],
  ]);
});
