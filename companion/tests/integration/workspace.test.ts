import { expect, it, vi } from "vitest";
import { connectDaemon } from "../../src/lib/daemon";
import type { Link, LinkEvents } from "../../src/lib/relay";

/** A computer that answers only when the test says so. */
function computer() {
  let events: LinkEvents | undefined;
  const link = { start: (listener: LinkEvents) => { events = listener; return () => { events = undefined; }; }, send: vi.fn(async () => {}) };
  return {
    link: link as Link, send: link.send as ReturnType<typeof vi.fn<(packet: unknown) => Promise<void>>>,
    open: () => events!.status("Connected", true), close: () => events!.status("Offline", false),
    receive: (value: unknown) => events!.packet(value),
  };
}

it("delivers an approval during a slow file response and drops incomplete data", async () => {
  const changed = vi.fn(), office = computer();
  const client = connectDaemon(office.link, "office", { status: vi.fn(), changed });
  client.start();
  office.open();
  const file = { workspace: "only", path: "x.ts" };
  const read = client.call("openFile", file);
  const document = { text: "a".repeat(32758) + "😀", revision: "abc" };
  const body = JSON.stringify(document);
  const token = crypto.randomUUID();
  const part = { token, offset: 0, text: body.slice(0, 32768), more: true };
  office.receive({ id: 1, part });
  expect(office.send).toHaveBeenLastCalledWith({ id: 1, request: { op: "nextPart", token, offset: 32768 } });
  const event = { changed: "approval", history: false, list: true };
  office.receive({ changes: [event] });
  expect(changed).toHaveBeenCalledWith([event]);
  const last = { token, offset: 32768, text: body.slice(32768), more: false };
  office.receive({ id: 1, part: last });
  await expect(read).resolves.toEqual(document);
  const dropped = client.call("openFile", file);
  office.receive({ id: 2, part });
  office.close();
  await expect(dropped).rejects.toThrow("Connection lost");
  office.open();
  const replay = client.call("openFile", file);
  office.receive({ id: 3, part: last });
  await expect(replay).rejects.toThrow("Invalid host response");
});

it("reconciles an unacknowledged phone decision and recovers changes on reconnect", async () => {
  const changes = vi.fn(), office = computer();
  const client = connectDaemon(office.link, "host", { status: vi.fn(), changed: changes });
  client.start();
  office.open();
  const list = client.call("list", {});
  office.receive({ id: 1, result: { protocol: 1, instance: "office", sequence: 7 } });
  await list;
  const answer = client.call("permission", { chat: "session", turn: "turn", request: "request", choice: "once" });
  const sent = office.send.mock.calls[1][0];
  expect(sent).toMatchObject({ request: { version: 1, op: "mutation", operation: expect.any(String) } });
  office.close();
  office.send.mockClear();
  office.open();
  expect(office.send.mock.calls[0][0]).toEqual(sent);
  expect(office.send.mock.calls[1][0]).toMatchObject({ request: { op: "resume", instance: "office", sequence: 7 } });
  office.receive({ id: 2, result: { applied: true } });
  const event = { instance: "office", sequence: 8, changes: [{ changed: "session", list: true, history: true }] };
  office.receive({ id: 3, result: { events: [event], reset: false } });
  await expect(answer).resolves.toEqual({ applied: true });
  office.receive(event);
  expect(changes).toHaveBeenCalledExactlyOnceWith(event.changes);
  office.receive({ ...event, sequence: 10 });
  expect(changes).toHaveBeenCalledWith([expect.objectContaining({ reset: true })]);
  office.close();
  await expect(client.call("read", { chat: "session" })).rejects.toThrow("Reconnect");
});

it("sends a change again when the connection was already gone, and reports any other failure", async () => {
  vi.useFakeTimers();
  try {
    const office = computer();
    const client = connectDaemon(office.link, "office", { status: vi.fn(), changed: vi.fn() });
    client.start();
    office.open();
    const list = client.call("list", {});
    office.receive({ id: 1, result: { protocol: 1, instance: "office", sequence: 7 } });
    await list;
    const message = { chat: "session", text: "Hello", turn: crypto.randomUUID() };
    office.send.mockRejectedValueOnce(Error("Reconnect to the computer first."));
    const sent = client.call("send", message);
    await vi.advanceTimersByTimeAsync(500);
    office.close();
    office.open();
    const packets = office.send.mock.calls.map(([packet]) => packet as { id: number }).filter(packet => packet.id === 2);
    expect(packets).toHaveLength(2);
    expect(packets[1]).toEqual(packets[0]);
    await vi.advanceTimersByTimeAsync(10_000);
    office.receive({ id: 2, result: { started: true } });
    await expect(sent).resolves.toEqual({ started: true });

    office.send.mockRejectedValueOnce(Error("Message too large."));
    const large = expect(client.call("send", message)).rejects.toThrow("too large");
    await vi.advanceTimersByTimeAsync(5000);
    await large;
    office.send.mockRejectedValueOnce(Error("Reconnect to the computer first."));
    await expect(client.call("read", { chat: "session" })).rejects.toThrow("Reconnect");
  } finally { vi.useRealTimers(); }
});

it("keeps the workspace readable and blocks untracked mutations when storage is denied", async () => {
  const office = computer();
  const client = connectDaemon(office.link, "office", { status: vi.fn(), changed: vi.fn() });
  const stop = client.start();
  office.open();
  vi.stubGlobal("localStorage", { get length() { throw Error("Access denied"); } });
  try {
    const list = client.call("list", {});
    office.receive({ id: 1, result: { protocol: 1, receipts: true, instance: "one", sequence: 0 } });
    await expect(list).resolves.toMatchObject({ instance: "one" });
    await expect(client.call("launch", { workspace: "main" })).rejects.toThrow("Enable device storage");
    expect(office.send).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    vi.unstubAllGlobals();
  }
});

it("recovers a lost task acknowledgement after restart without resending the task", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() { return storage.size; },
    key: (index: number) => [...storage.keys()][index] ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
  });
  const recovery = vi.fn();
  async function attach(owner: string) {
    const other = computer();
    const client = connectDaemon(other.link, owner, { status: vi.fn(), changed: vi.fn(), recovery });
    const stop = client.start();
    other.open();
    const list = client.call("list", {});
    other.receive({ id: 1, result: { protocol: 1, receipts: true, instance: "one", sequence: 0 } });
    await list;
    return { ...other, client, stop };
  }
  try {
    const operation = crypto.randomUUID();
    const start = { workspace: "private", task: "confidential", revision: "v1" };
    const before = await attach("office");
    const sent = before.client.call("launch", start, operation);
    expect([...storage.values()]).toEqual(["launch"]);
    before.stop();
    await expect(sent).rejects.toThrow("Disconnected");
    const other = await attach("home");
    expect(other.send).toHaveBeenCalledTimes(1);
    other.stop();
    const after = await attach("office");
    expect(after.send).toHaveBeenCalledTimes(2);
    expect(after.send.mock.calls[1][0]).toEqual({ id: 2, request: { op: "receipt", operation } });
    after.receive({ id: 2, result: { status: "completed" } });
    await Promise.resolve();
    expect(recovery).toHaveBeenLastCalledWith([{ operation, action: "launch", status: "completed" }]);
    await expect(after.client.call("launch", start)).rejects.toThrow("Review");
    expect(after.send).toHaveBeenCalledTimes(2);
    after.client.acknowledge(operation);
    expect(storage.size).toBe(0);
    after.stop();
  } finally {
    vi.unstubAllGlobals();
  }
});
