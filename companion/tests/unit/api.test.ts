import { expect, it } from "vitest";
import { origin, reconcile } from "../../src/lib/api";
import { demo } from "../../src/lib/demo";
it("isolates desktops and drops hidden projects", () => {
  const s = demo();
  expect(() => reconcile(s, { ...s, desktop: "other" })).toThrow();
  expect(reconcile(undefined, { ...s, projects: [] }).chats).toEqual([]);
});
it("ignores old snapshots", () => {
  const s = demo();
  expect(reconcile(s, { ...s, sequence: 0 })).toBe(s);
});
it("only stores HTTPS tailnet roots", () => {
  expect(origin("https://pc.demo.ts.net")).toBe("https://pc.demo.ts.net");
  for (const x of [
    "http://pc.demo.ts.net",
    "https://pc.ts.net.invalid",
    "https://pc.ts.net/login",
  ])
    expect(() => origin(x)).toThrow();
});

it("drops removed projects on a later snapshot and rejects another service epoch",()=>{
  const prev={...demo(),epoch:"one"};
  const next={...prev,sequence:prev.sequence+1,projects:[prev.projects[1]]};
  expect(reconcile(prev,next).chats.map(chat=>chat.project)).toEqual(["mobile"]);
  expect(()=>reconcile(prev,{...next,epoch:"two"})).toThrow("restarted");
});
