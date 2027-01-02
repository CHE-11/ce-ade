import { expect, it } from "vitest";
import { needsAttention, permitted, type Chat } from "../../src/lib/catalog";
import { desktops } from "../../src/components/CompanionShell";
import { blank, projectList } from "../../src/lib/list-filters";
import type { Feed } from "../../src/lib/feed";

it("counts requests, unread completions and failures, not ordinary activity", () => {
  const chats = ["done", "idle", "cancelled", "running", "attention", "failure", "unknown"].map(
    (status) => ({ status, actions: [] }) as unknown as Chat,
  );
  chats.push({
    ...chats[3],
    actions: [
      { id: "1", kind: "approval", title: "Run", body: "" },
      { id: "2", kind: "plan", title: "Review", body: "" },
    ],
  });
  expect(chats.filter(needsAttention).map((c) => c.status)).toEqual([
    "attention",
    "failure",
    "running",
  ]);
  expect(needsAttention({ ...chats[1], error: "Message not sent" })).toBe(true);
  expect(chats.filter((c) => needsAttention(c) && c.actions.length)).toHaveLength(1);
});
it("keeps creation, sending and approval permissions independent", () => {
  const access = { create: false, send: true, decide: false };
  expect(permitted(access, { kind: "read", id: "x", limit: 60 })).toBe(true);
  expect(permitted(access, { kind: "create", agent: "a", project: "p", text: "hello" })).toBe(false);
  expect(permitted(access, { kind: "send", id: "x", text: "hello" })).toBe(true);
  expect(permitted(access, { kind: "decide", id: "x", action: "y", choice: "once" })).toBe(false);
  expect(permitted(access, { kind: "askApproval", id: "x", action: "y" })).toBe(false);
  expect(permitted({ ...access, decide: true }, { kind: "askApproval", id: "x", action: "y" })).toBe(true);
  expect(permitted(access, {kind:"stop", id:"x", turn:"one"})).toBe(false);
  expect(permitted(access, { kind: "queue", id: "x", item: "q1", action: "cancel" })).toBe(true);
  expect(permitted({ ...access, send: false }, { kind: "queue", id: "x", item: "q1", action: "send" })).toBe(false);
  expect(permitted(access, { kind: "createProject", name: "notes" })).toBe(false);
  expect(permitted({ ...access, create: true }, { kind: "createProject", name: "notes" })).toBe(true);
  expect(permitted({ create: true, send: false, decide: false }, { kind: "createProject", name: "notes" })).toBe(false);
});
it("isolates project filters and recent chat matches by desktop", () => {
  const threads = ["office","home"].map((device, index) => ({
    device, thread:"shared", catalog:{
      version:2, seen:1, projects:[{id:"p",name:"Same",agents:["agent"]}],
      chats:[
        {actions:[],id:"first", project:"p", title:"Task", updated:2+index},
        {actions:[],id:"second", project:"p", title:"Other", updated:1},
        {id:"ai", project:"",title:"Task", updated:10},
      ],
    },
  }));
  const devices = desktops({threads} as unknown as Feed);
  expect(devices[0].data.chats.map(chat => chat.id)).toEqual(["first","second"]);
  const key = JSON.stringify(["home","shared","p"]);
  const selected = projectList(devices,"",{...blank,project:key},"Updated",false,0);
  expect([...selected.visibleProjects]).toEqual([key]);
  expect(selected.matching.map(e => e.desktop.device)).toEqual(["home","home"]);
  const recent = projectList(devices,"",{...blank,query:"task"},"Updated",false,0);
  expect(recent.matching.map(e => e.desktop.device)).toEqual(["home","office"]);
  expect(projectList(devices,"",{...blank,project:key,query:"other"},"Updated",false,0).matching.map(e=>e.desktop.device)).toEqual(["home"]);
  const office = projectList(devices,"office",{...blank,query:"same"},"Updated",false,0);
  expect(office.matching.map(e=>e.desktop.device)).toEqual(["office","office"]);
  expect(office.entries.map(e=>e.desktop.device)).toEqual(["office","office"]);
  expect(office.projects.map(p=>p.desktop.device)).toEqual(["office"]);
  const offline = projectList(devices,"missing",blank,"Updated",false,0);
  expect(offline.projects).toEqual([]);
  expect(offline.entries).toEqual([]);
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
    surface: "Agent Chat",
    catalog: seen ? { version: 2, seen, projects: [], chats: [] } : undefined,
  }));
  const privateChats = ["AI Chat", "Chat Mode"].map(surface => ({ surface, device:"one", thread:"private" }));
  expect(desktops({ threads: [...threads, ...privateChats] } as Feed).map((d) => [d.device, d.thread])).toEqual([
    ["two", "1"],
    ["one", "2"],
    ["two", "0"],
  ]);
});
