import { expect, it, vi } from "vitest";
import type { ComputerChannel, ComputerLink, Identity } from "../../src/lib/relay";
import { connectDaemon } from "../../src/lib/daemon";

const transport = vi.hoisted(() => ({ channels: [] as ComputerChannel[] }));
vi.mock("../../src/lib/relay", () => ({
  relayClient({ computers }: { computers: ComputerChannel }) {
    transport.channels.push(computers);
    return { start: () => () => {} };
  },
}));

it("delivers an approval during a slow file response and drops incomplete and replayed data", async () => {
  const changed = vi.fn();
  const client = connectDaemon({ origin: "https://example.org", computer: { owner: "office", name: "Office", key: "key" } },
    {} as Identity, "Phone", { status: vi.fn(), paired: vi.fn(), changed });
  const channel = transport.channels.at(-1)!;
  const first: ComputerLink = { key: "phone", send: vi.fn(async () => {}), close() {} };
  channel.open(first);
  const file = { workspace: "only", path: "x.ts" };
  const read = client.call("openFile", file);
  const document = { text: "a".repeat(32758) + "😀", revision: "abc" };
  const body = JSON.stringify(document);
  const token = crypto.randomUUID();
  const part = { token, offset: 0, text: body.slice(0, 32768), more: true };
  channel.receive(first, { id: 1, part });
  expect(first.send).toHaveBeenLastCalledWith({ id: 1, request: { op: "nextPart", token, offset: 32768 } }, expect.any(Function));
  const event = { changed: "approval", history: false, list: true };
  channel.receive(first, { changes: [event] });
  expect(changed).toHaveBeenCalledWith([event]);
  const last = { token, offset: 32768, text: body.slice(32768), more: false };
  channel.receive(first, { id: 1, part: last });
  await expect(read).resolves.toEqual(document);
  const dropped = client.call("openFile", file);
  channel.receive(first, { id: 2, part });
  channel.closed(first);
  await expect(dropped).rejects.toThrow("Connection lost");
  const second = { ...first };
  channel.open(second);
  const replay = client.call("openFile", file);
  channel.receive(first, { id: 3, part });
  channel.receive(second, { id: 3, part: last });
  await expect(replay).rejects.toThrow("Invalid host response");
});

it("reconciles an unacknowledged phone decision and recovers changes on reconnect", async () => {
  const changes = vi.fn();
  const client = connectDaemon({ origin: "https://example.org", computer: { owner: "host", name: "Office", key: "key" } },
    {} as Identity, "Phone", { status: vi.fn(), paired: vi.fn(), changed: changes });
  const channel = transport.channels.at(-1)!;
  const send = vi.fn(async () => {});
  const first: ComputerLink = { key: "laptop", send, close() {} };
  channel.open(first);
  const list = client.call("list", {});
  channel.receive(first, { id: 1, result: { protocol: 1, instance: "office", sequence: 7 } });
  await list;
  const answer = client.call("permission", { chat: "session", turn: "turn", request: "request", choice: "once" });
  const sent = vi.mocked(first.send).mock.calls[1][0];
  expect(sent).toMatchObject({ request: { version: 1, op: "mutation", operation: expect.any(String) } });
  channel.closed(first);
  const second: ComputerLink = { key: "phone", send: vi.fn(async () => {}), close() {} };
  channel.open(second);
  expect(vi.mocked(second.send).mock.calls[0][0]).toEqual(sent);
  expect(vi.mocked(second.send).mock.calls[1][0]).toMatchObject({ request: { op: "resume", instance: "office", sequence: 7 } });
  channel.receive(first, { id: 2, error: "stale link" });
  channel.receive(second, { id: 2, result: { applied: true } });
  const event = { instance: "office", sequence: 8, changes: [{ changed: "session", list: true, history: true }] };
  channel.receive(second, { id: 3, result: { events: [event], reset: false } });
  await expect(answer).resolves.toEqual({ applied: true });
  channel.receive(second, event);
  expect(changes).toHaveBeenCalledExactlyOnceWith(event.changes);
  channel.receive(second, { ...event, sequence: 10 });
  expect(changes).toHaveBeenCalledWith([expect.objectContaining({ reset: true })]);
  channel.closed(second);
  await expect(client.call("read", { chat: "session" })).rejects.toThrow("Reconnect");
});

it("keeps the workspace readable and blocks untracked mutations when storage is denied", async () => {
  const client = connectDaemon({ origin: "https://example.org", computer: { owner: "office", name: "Office", key: "key" } },
    { id: "phone" } as Identity, "Phone", { status: vi.fn(), paired: vi.fn(), changed: vi.fn() });
  const channel = transport.channels.at(-1)!;
  const link: ComputerLink = { key: "phone", send: vi.fn(async () => {}), close() {} };
  const stop = client.start();
  channel.open(link);
  vi.stubGlobal("localStorage", { get length() { throw Error("Access denied"); } });
  try {
    const list = client.call("list", {});
    channel.receive(link, { id: 1, result: { protocol: 1, receipts: true, instance: "one", sequence: 0 } });
    await expect(list).resolves.toMatchObject({ instance: "one" });
    await expect(client.call("launch", { workspace: "main" })).rejects.toThrow("Enable device storage");
    expect(link.send).toHaveBeenCalledTimes(1);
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
    const client = connectDaemon({ origin: "https://example.org", computer: { owner, name: "Office", key: "key" } },
      { id: "mobile" } as Identity, "Phone", { status: vi.fn(), paired: vi.fn(), changed: vi.fn(), recovery });
    const channel = transport.channels.at(-1)!;
    const link: ComputerLink = { key: "phone", send: vi.fn(async () => {}), close() {} };
    const stop = client.start();
    channel.open(link);
    const list = client.call("list", {});
    channel.receive(link, { id: 1, result: { protocol: 1, receipts: true, instance: "one", sequence: 0 } });
    await list;
    return { client, link, channel, stop };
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
    expect(other.link.send).toHaveBeenCalledTimes(1);
    other.stop();
    const after = await attach("office");
    expect(after.link.send).toHaveBeenCalledTimes(2);
    expect(vi.mocked(after.link.send).mock.calls[1][0]).toEqual({ id: 2, request: { op: "receipt", operation } });
    after.channel.receive(after.link, { id: 2, result: { status: "completed" } });
    await Promise.resolve();
    expect(recovery).toHaveBeenLastCalledWith([{ operation, action: "launch", status: "completed" }]);
    await expect(after.client.call("launch", start)).rejects.toThrow("Review");
    expect(after.link.send).toHaveBeenCalledTimes(2);
    after.client.acknowledge(operation);
    expect(storage.size).toBe(0);
    after.stop();
  } finally {
    vi.unstubAllGlobals();
  }
});
