import { expect, it, vi, afterEach } from "vitest";
import { api, Locked } from "../../src/lib/api";
import {
  prepareCommand,
  sendCommand,
  Rejected,
  reconcile,
} from "../../src/lib/api";
import { demo } from "../../src/lib/demo";
it("keeps the exact submitted body on retry", async () => {
  const source = { answers: [{ selected: ["first"] }] };
  const ticket = prepareCommand("questions/abc", source, "test-key");
  source.answers[0].selected.push("second");
  expect(() => Object.assign(ticket, { payload: "{}" })).toThrow();
  const request = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValueOnce(new Response(null, { status: 410 }));
  vi.stubGlobal("fetch", request);
  await expect(sendCommand(ticket)).rejects.toThrow("offline");
  await expect(sendCommand(ticket)).rejects.toBeInstanceOf(Rejected);
  expect(request.mock.calls.map((call) => call[1].body)).toEqual([
    ticket.payload,
    ticket.payload,
  ]);
  expect(ticket.payload).not.toContain("second");
});
it("suppresses the entire restricted chat preview", () => {
  const data = demo();
  data.chats[0].historyCursor="latest";
  data.chats[0].requests[0].restricted = true;
  const view = reconcile(undefined, data).chats[0];
  expect(view.historyCursor).toBeUndefined();
  expect(view.files).toEqual([]);
  expect(view.messages).toEqual([]);
  expect(JSON.stringify(view)).not.toContain("palette");
});
afterEach(() => {
  vi.unstubAllGlobals();
});
it("rejects expired sessions and carries the mutation key", async () => {
  const f = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", f);
  await expect(api("chats", {}, "key")).rejects.toThrow(Locked);
  expect(f.mock.calls[0][1].headers["Idempotency-Key"]).toBe("key");
});

it("keeps history reads same-origin and out of caches",async()=>{
  const fetch=vi.fn().mockResolvedValue(Response.json({messages:[],cursor:null}));
  vi.stubGlobal("fetch",fetch);
  await api("chats/id/history",{cursor:"latest"});
  expect(fetch.mock.calls[0][0]).toBe("/api/v1/chats/id/history");
  expect(fetch.mock.calls[0][1]).toMatchObject({cache:"no-store",credentials:"same-origin",redirect:"error"});
});
