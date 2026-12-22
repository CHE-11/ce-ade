import { expect, it } from "vitest";
import { needsAttention, permitted, type Chat } from "../../src/lib/catalog";
import { desktops, projectList } from "../../src/components/CompanionShell";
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
  expect(permitted(access, {kind:"stop", id:"x", turn:"one"})).toBe(false);
});
it("isolates favorites, project filters, and recent chat matches by desktop", () => {
  const threads = ["office","home"].map((device, index) => ({
    device, thread:"shared", catalog:{
      version:2, seen:1, projects:[{id:"p",name:"Same",agents:["agent"]}],
      chats:[
        {id:"first", project:"p", title:"Task", updated:2+index},
        {id:"second", project:"p", title:"Other", updated:1},
        {id:"ai", project:"",title:"Task", updated:10},
      ],
    },
  }));
  const devices = desktops({threads} as unknown as Feed);
  const key = JSON.stringify(["home","shared","p"]);
  const pinned = projectList(devices,"","","Pinned",[key],"");
  expect([...pinned.visibleProjects]).toEqual([key]);
  expect(pinned.matching.map(e => e.desktop.device)).toEqual(["home","home"]);
  const recent = projectList(devices,"","","Recent",[],"task");
  expect(recent.matching.map(e => e.desktop.device)).toEqual(["home","office"]);
  expect(projectList(devices,"",key,"All",[],"other").matching.map(e=>e.desktop.device)).toEqual(["home"]);
  expect(projectList(devices,"office","","All",[],"same").matching.map(e=>e.desktop.device)).toEqual(["office","office"]);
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
