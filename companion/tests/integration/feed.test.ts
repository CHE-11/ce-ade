import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openComputer, type View } from "../../src/lib/feed";
import type { Request } from "../../src/lib/catalog";
import { daemonVersionWarning } from "../../src/lib/daemon";
import type { LinkEvents } from "../../src/lib/relay";

type Command = { op: string } & Record<string, unknown>;
const workspaces = [
  { id: "main", project: "p", main: 0, name: "Main", git: true, managed: false },
  { id: "tree", project: "p", main: 0, name: "agent-1", git: true, managed: true, writable: true },
];
const row = { id: "chat-1", title: "Fix the menu", provider: "codex", project: 1, workspace: "tree", updated: "2026-01-02T03:04:05Z",
  running: false, waiting: false, turn: null as string | null, requests: [] as unknown[], outcome: "done" };

/** Answers like the daemon of a computer with one project and one chat. */
function office() {
  let events: LinkEvents | undefined, sequence = 0;
  const calls: Command[] = [];
  const answers: Record<string, (command: Command) => unknown> = {
    list: () => ({ protocol: 1, receipts: true, instance: "one", sequence, count: 1, chats: [row], workspaces, providers: ["codex"],
      models: { codex: ["fast"] }, projects: ["C:\\work\\site", "C:\\trees\\agent-1"], pushKey: "key" }),
    read: () => ({ history: [{ user: true, text: "Hi" }, { user: false, text: "Hello" }], before: 0, turn: row.turn, queue: [] }),
    receipt: () => ({ status: "completed" }),
    resume: () => ({ instance: "one", sequence, reset: false, events: [] }),
  };
  const link = {
    start(listener: LinkEvents) { events = listener; queueMicrotask(() => events?.status("Connected", true)); return () => { events = undefined; }; },
    async send(packet: unknown) {
      const { id, request } = packet as { id: number; request: Command & { request?: Command } };
      const command = request.op === "mutation" ? request.request! : request;
      calls.push(command);
      const answer = answers[command.op];
      queueMicrotask(() => {
        try {
          const result = answer ? answer(command) : {};
          if (result !== "silence") events?.packet({ id, result });
        } catch (error) { events?.packet({ id, error: (error as Error).message }); }
      });
    },
  };
  return {
    link, calls, answers,
    status: (connected: boolean) => events?.status(connected ? "Connected" : "Offline", connected),
    change: (change: object) => events?.packet({ instance: "one", sequence: ++sequence, changes: [change] }),
  };
}

let computer: ReturnType<typeof office>, session: ReturnType<typeof openComputer>, view: View;
const catalog = () => view.feed.threads[0].catalog!;
const chat = (id = "chat-1") => catalog().chats.find(chat => chat.id === id)!;
async function command(value: Request) {
  const send = await session.client.prepare({ device: "Office", thread: "workspace" }, value);
  await send();
  return send.id;
}
const outcome = (id: string) => vi.waitFor(() => {
  const found = view.feed.commands.find(command => command.id === id);
  expect(found).toBeDefined();
  return found!.status;
});

beforeEach(async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() { return storage.size; }, key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  Object.assign(row, { turn: null, running: false, requests: [], outcome: "done", updated: "2026-01-02T03:04:05Z" });
  await connect();
});
async function connect() {
  computer = office();
  const previous = view;
  session = openComputer({
    computer: { origin: "https://relay.test", owner: "a".repeat(64), key: "key", name: "Office" }, name: "Phone",
    link: computer.link, update: next => { view = next; },
  });
  await vi.waitFor(() => {
    expect(view).not.toBe(previous);
    expect(view.feed.threads).toHaveLength(1);
  });
}
afterEach(() => { session.stop(); vi.unstubAllGlobals(); });

it("warns about different daemon releases without blocking the composer and clears on refresh", async () => {
  const warning = () => daemonVersionWarning(catalog().daemonVersion, "1.2.3");
  expect(warning()).toBeNull(); // Older daemons omit the release.
  const initial = view.shared!;
  for (const daemonVersion of ["1.2.2", "1.2.4", "1.2.3"]) {
    computer.answers.list = () => ({ ...initial, daemonVersion });
    computer.change({ list: true });
    await vi.waitFor(() => expect(catalog().daemonVersion).toBe(daemonVersion));
    if (daemonVersion === "1.2.3") expect(warning()).toBeNull();
    else {
      expect(warning()).toContain(daemonVersion);
      expect(warning()).toContain("1.2.3");
    }
    expect(catalog().access.send).toBe(true);
    expect(catalog().canQueue).toBe(true);
  }
});

it("discovers only the requested provider and reads its names and default from the next list", async () => {
  expect(view.feed.refreshModels).toBeUndefined();
  const cached = { ...view.shared!, refreshModels: true, providers: ["codex", "other"], models: {} };
  computer.answers.list = () => cached;
  computer.change({ list: true });
  await vi.waitFor(() => expect(view.feed.refreshModels).toBeDefined());
  computer.answers.models = () => {
    computer.answers.list = () => ({ ...cached, models: { codex: ["fast", "pro"] },
      modelNames: { codex: { fast: "Fast model" } }, defaultModels: { codex: "fast" } });
    return { refreshed: true };
  };
  const refresh = view.feed.refreshModels!;
  const first = refresh("codex");
  expect(catalog().providers![0].loading).toBe(true);
  await Promise.all([first, refresh("codex", true)]);
  await refresh("codex");
  expect(computer.calls.filter(call => call.op === "models")).toEqual([{ op: "models", provider: "codex" }]);
  expect(catalog().providers![0]).toMatchObject({ loading: false, defaultModel: "fast",
    models: [{ id: "fast", label: "Fast model" }, { id: "pro", label: "pro" }] });
  await refresh("codex", true);
  expect(computer.calls.filter(call => call.op === "models")).toHaveLength(2);
});

it("keeps cached models on discovery failure and permits retry and rediscovery after reconnect", async () => {
  const cached = { ...view.shared!, refreshModels: true };
  computer.answers.list = () => cached;
  computer.change({ list: true });
  await vi.waitFor(() => expect(view.feed.refreshModels).toBeDefined());
  computer.answers.models = () => { throw Error("Check sign-in"); };
  await view.feed.refreshModels!("codex");
  expect(catalog().providers![0]).toMatchObject({ loading: false, modelError: "Check sign-in", models: [{ id: "fast" }] });
  computer.answers.models = () => ({ refreshed: true });
  await view.feed.refreshModels!("codex", true);
  expect(catalog().providers![0].modelError).toBeUndefined();
  computer.status(false);
  await view.feed.refreshModels?.("codex", true);
  computer.status(true);
  await vi.waitFor(() => expect(view.feed.refreshModels).toBeDefined());
  await view.feed.refreshModels!("codex");
  expect(computer.calls.filter(call => call.op === "models")).toHaveLength(3);
});

it("lists projects without their worktrees and puts each chat under its project", async () => {
  expect(view.feed.online).toBe(true);
  expect(catalog().projects).toEqual([{ id: "main", name: "site", agents: ["codex"] }]);
  expect(chat()).toMatchObject({ project: "main", worktree: "agent-1", status: "done", updated: Date.parse(row.updated), actions: [] });
  expect(chat().messages).toBeUndefined();
  await command({ kind: "read", id: "chat-1", limit: 60 });
  expect(chat().messages!.map(message => message.text)).toEqual(["Hi", "Hello"]);
  expect(chat().more).toBe(false);
});

it("baselines existing results and remembers completions across time away until successfully opened", async () => {
  expect(chat().status).toBe("done");
  session.stop();
  row.updated = "2026-01-02T03:05:00Z";
  await connect();
  expect(chat().status).toBe("attention");
  const read = { kind: "read", id: row.id, limit: 60 } as const;
  const history = computer.answers.read;
  computer.answers.read = () => { throw Error("History unavailable"); };
  await expect(command(read)).rejects.toThrow("History unavailable");
  expect(chat().status).toBe("attention");
  computer.answers.read = history;
  await command(read);
  expect(chat().status).toBe("done");
  session.stop();
  await connect();
  expect(chat().status).toBe("done");
});

it("does not mark a watched chat read when it finishes in the background", async () => {
  await command({ kind: "read", id: row.id, limit: 60 });
  Object.assign(row, { turn: "turn-1", running: true });
  computer.answers.live = () => ({ turn: "turn-1", prompt: "Go", text: "", offset: 0, more: false });
  computer.change({ changed: row.id, list: true, history: true });
  await vi.waitFor(() => expect(chat().status).toBe("running"));
  Object.assign(row, { turn: null, running: false });
  computer.change({ changed: row.id, list: true, history: true });
  await vi.waitFor(() => expect(chat().status).toBe("attention"));
  vi.stubGlobal("document", { hidden: true });
  await command({ kind: "read", id: row.id, limit: 60 });
  expect(chat().status).toBe("attention");
  vi.stubGlobal("document", { hidden: false });
  await command({ kind: "read", id: row.id, limit: 60 });
  expect(chat().status).toBe("done");
});

it("hides a previously opened chat and rejects creation when its project is no longer shared", async () => {
  await command({ kind: "read", id: row.id, limit: 60 });
  expect(chat().messages).toHaveLength(2);
  const previous = view.shared!;
  computer.answers.list = () => ({ ...previous, sequence: 1, count: 0, projects: [], workspaces: [], chats: [] });
  computer.change({ changed: "", list: true, history: false });
  await vi.waitFor(() => expect(catalog().projects).toEqual([]));
  expect(catalog().chats).toEqual([]);
  const id = await command({ kind: "create", project: "main", agent: "codex", text: "New chat" });
  expect(await outcome(id)).toBe("rejected");
  expect(computer.calls.some(call => call.op === "create")).toBe(false);
});

it("follows the text of a running turn and returns to the saved chat when it ends", async () => {
  await command({ kind: "read", id: "chat-1", limit: 60 });
  Object.assign(row, { turn: "turn-1", running: true });
  let answer = { text: "Work", offset: 4 };
  computer.answers.live = ({ offset }) => ({ turn: "turn-1", prompt: offset ? "" : "Go", tool: "", requests: [], more: false, ...answer });
  computer.change({ changed: "chat-1", list: true, history: true });
  await vi.waitFor(() => expect(chat().messages!.map(message => message.text)).toEqual(["Hi", "Hello", "Go", "Work"]));
  expect(chat()).toMatchObject({ status: "running", stopTurn: "turn-1" });
  answer = { text: "ing", offset: 7 };
  computer.change({ changed: "chat-1", list: false, history: false });
  await vi.waitFor(() => expect(chat().messages!.at(-1)!.text).toBe("Working"));
  Object.assign(row, { turn: null, running: false, outcome: "error" });
  computer.answers.read = () => ({ history: [{ user: false, text: "Working on it" }], before: 0, turn: null, queue: [] });
  computer.change({ changed: "chat-1", list: true, history: true });
  await vi.waitFor(() => expect(chat()).toMatchObject({ status: "failure", messages: [{ text: "Working on it" }] }));
});

it("sends with the chosen model and mode, and queues behind a running turn", async () => {
  expect(await outcome(await command({ kind: "send", id: "chat-1", text: "Next", inference: { model: "fast", thinking: null, mode: "plan" } }))).toBe("submitted");
  expect(computer.calls.find(call => call.op === "send")).toMatchObject({ chat: "chat-1", text: "Next", model: "fast", mode: "plan" });
  expect(computer.calls.find(call => call.op === "send")).not.toHaveProperty("queue");
  Object.assign(row, { turn: "turn-1", running: true });
  computer.change({ changed: "chat-1", list: true, history: true });
  await vi.waitFor(() => expect(chat().status).toBe("running"));
  await outcome(await command({ kind: "send", id: "chat-1", text: "Later" }));
  expect(computer.calls.findLast(call => call.op === "send")).toMatchObject({ text: "Later", queue: true, mode: "agent" });
});

it("starts a chat in the chosen project and gives the text back when it was not sent", async () => {
  computer.answers.create = () => {
    computer.answers.list = () => ({ protocol: 1, receipts: true, instance: "one", sequence: 0, count: 2, workspaces, providers: ["codex"],
      projects: ["/work/site", "/trees/agent-1"], chats: [row, { ...row, id: "chat-2", outcome: undefined }] });
    return { chat: "chat-2" };
  };
  computer.answers.send = () => { throw Error("Install this provider first."); };
  const id = await command({ kind: "create", project: "main", agent: "codex", text: "Start" });
  await outcome(id);
  expect(catalog().results[id]).toBe("chat-2");
  expect(computer.calls.find(call => call.op === "create")).toMatchObject({ project: 0, workspace: "main", provider: "codex" });
  await vi.waitFor(() => expect(chat("chat-2")).toMatchObject({ draft: "Start", error: expect.stringContaining("Install this provider") }));
});

it("offers only the answers that the computer takes from this device", async () => {
  Object.assign(row, { turn: "turn-1", running: true, requests: [
    { kind: "permission", id: "p", title: "Run", preview: "rm x", canAllow: false },
    { kind: "question", id: "q", questions: [{ question: "Which?", options: ["A", "B"], multiSelect: true }, { question: "Why?" }] },
  ] });
  computer.change({ changed: "chat-1", list: true, history: false });
  await vi.waitFor(() => expect(chat().actions).toHaveLength(2));
  expect(chat().actions[0]).toMatchObject({ kind: "approval", choices: ["deny"] });
  await outcome(await command({ kind: "decide", id: "chat-1", action: "q", choice: "answer", answers: [{ id: "0", selected: ["A", "B"], other: "C" }] }));
  expect(computer.calls.find(call => call.op === "question")).toMatchObject({ turn: "turn-1", request: "q", answers: ["A, B, C", null] });
  const refused = await command({ kind: "decide", id: "chat-1", action: "p", choice: "alwaysAny" });
  expect(await outcome(refused)).toBe("rejected");
  expect(computer.calls.some(call => call.op === "permission")).toBe(false);
});

it("gives every answer that the computer offers for its own chats", async () => {
  Object.assign(row, { turn: "turn-1", running: true, requests: [
    { kind: "permission", id: "p", title: "Run", preview: "cargo build", canAllow: true, choices: ["once", "deny", "allowTurn", "alwaysProject", "never"] },
    { kind: "permission", id: "old", title: "Run", preview: "cargo build", canAllow: true },
  ] });
  computer.change({ changed: "chat-1", list: true, history: false });
  await vi.waitFor(() => expect(chat().actions).toHaveLength(2));
  expect(chat().actions.map(action => action.choices)).toEqual([["once", "deny", "allowTurn", "alwaysProject", "never"], ["once", "deny"]]);
  for (const choice of ["once", "deny", "allowTurn", "alwaysProject", "never"] as const) {
    computer.calls.length = 0;
    expect(await outcome(await command({ kind: "decide", id: "chat-1", action: "p", choice }))).toBe("submitted");
    expect(computer.calls.find(call => call.op === "permission")).toMatchObject({ turn: "turn-1", request: "p", choice });
  }
  computer.calls.length = 0;
  for (const [action, choice] of [["p", "alwaysAny"], ["old", "never"]] as const)
    expect(await outcome(await command({ kind: "decide", id: "chat-1", action, choice }))).toBe("rejected");
  expect(computer.calls.some(call => call.op === "permission")).toBe(false);
});

it("asks what became of a message whose answer was lost, and never sends it twice", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    computer.answers.send = () => "silence";
    const id = await command({ kind: "send", id: "chat-1", text: "Once" });
    await vi.advanceTimersByTimeAsync(25_000);
    await vi.advanceTimersByTimeAsync(100);
    expect(computer.calls.filter(call => call.op === "send")).toHaveLength(1);
    expect(computer.calls.find(call => call.op === "receipt")).toMatchObject({ operation: id });
    expect(view.feed.commands.find(command => command.id === id)!.status).toBe("submitted");
    expect(view.recovery).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it("tracks an unanswered decision without saving its text or sending a second answer", async () => {
  Object.assign(row, { turn: "turn-1", running: true, requests: [
    { kind: "question", id: "q", questions: [{ question: "Which?" }] },
  ] });
  computer.change({ changed: row.id, list: true, history: false });
  await vi.waitFor(() => expect(chat().actions).toHaveLength(1));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    computer.answers.question = () => "silence";
    computer.answers.receipt = () => ({ status: "pending" });
    const answer = (other: string): Request => ({
      kind: "decide", id: row.id, action: "q", choice: "answer", answers: [{ id: "0", selected: [], other }],
    });
    const submit = await session.client.prepare({ device: "Office", thread: "workspace" }, answer("Private answer"));
    await Promise.all([submit(), submit()]);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await outcome(submit.id)).toBe("uncertain");
    const pending = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
      .filter(key => key.startsWith("ce-ade.pending.")).map(key => localStorage.getItem(key));
    expect(pending()).toEqual(["question"]);
    expect(localStorage.getItem(`companion.seen.${view.feed.me}`) ?? "").not.toContain("Private answer");
    expect(await outcome(await command(answer("Changed answer")))).toBe("rejected");
    computer.answers.receipt = () => ({ status: "completed" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await outcome(submit.id)).toBe("submitted");
    expect(computer.calls.filter(call => call.op === "question")).toHaveLength(1);
    expect(pending()).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it("enables archiving only when the host supports it and removes archived idle chats", async () => {
  expect(catalog().access.archive).toBe(false);
  expect(await outcome(await command({ kind: "archive", id: "chat-1", segment: "chat-1" }))).toBe("rejected");
  expect(computer.calls.some(call => call.op === "archive")).toBe(false);

  const advertised = { ...view.shared!, archive: true };
  computer.answers.list = () => advertised;
  computer.change({ list: true });
  await vi.waitFor(() => expect(catalog().access.archive).toBe(true));

  Object.assign(row, { turn: "turn-1", running: true });
  computer.change({ changed: "chat-1", list: true, history: false });
  await vi.waitFor(() => expect(chat().status).toBe("running"));
  expect(await outcome(await command({ kind: "archive", id: "chat-1", segment: "chat-1" }))).toBe("rejected");
  expect(computer.calls.some(call => call.op === "archive")).toBe(false);

  Object.assign(row, { turn: null, running: false });
  computer.change({ changed: "chat-1", list: true, history: false });
  await vi.waitFor(() => expect(chat().status).toBe("attention"));
  computer.answers.archive = () => {
    computer.answers.list = () => ({ ...advertised, count: 0, chats: [] });
    return { archived: true };
  };
  expect(await outcome(await command({ kind: "archive", id: "chat-1", segment: "chat-1" }))).toBe("submitted");
  expect(computer.calls.find(call => call.op === "archive")).toEqual({ op: "archive", chat: "chat-1" });
  expect(catalog().chats).toEqual([]);
});

it("refuses stale or queued archives and keeps the row when the host rejects the request", async () => {
  const advertised = { ...view.shared!, archive: true };
  computer.answers.list = () => advertised;
  computer.change({ list: true });
  await vi.waitFor(() => expect(catalog().access.archive).toBe(true));
  const request = { kind: "archive", id: row.id, segment: row.id } as const;
  expect(await outcome(await command({ ...request, segment: "old" }))).toBe("rejected");
  computer.answers.read = () => ({ history: [], before: 0, turn: null, queue: [{ turn: "next", text: "Later" }] });
  await command({ kind: "read", id: row.id, limit: 60 });
  expect(await outcome(await command(request))).toBe("rejected");
  expect(computer.calls.some(call => call.op === "archive")).toBe(false);

  computer.answers.read = () => ({ history: [], before: 0, turn: null, queue: [] });
  computer.change({ changed: row.id, history: true });
  await vi.waitFor(() => expect(chat().queue).toEqual([]));
  computer.answers.archive = () => { throw Error("Wait for the current turn to finish."); };
  const id = await command(request);
  expect(await outcome(id)).toBe("rejected");
  expect(catalog().results[id]).toBe("error:Wait for the current turn to finish.");
  expect(chat().id).toBe(row.id);
});

it("reconciles an unanswered archive once and stops polling the removed chat", async () => {
  const advertised = { ...view.shared!, archive: true };
  computer.answers.list = () => advertised;
  computer.change({ list: true });
  await vi.waitFor(() => expect(catalog().access.archive).toBe(true));
  await command({ kind: "read", id: row.id, limit: 60 });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    computer.answers.archive = () => {
      computer.answers.list = () => ({ ...advertised, count: 0, chats: [] });
      computer.answers.read = () => { throw Error("Chat unavailable"); };
      return "silence";
    };
    const id = await command({ kind: "archive", id: row.id, segment: row.id });
    await vi.advanceTimersByTimeAsync(25_000);
    expect(await outcome(id)).toBe("submitted");
    expect(view.recovery).toEqual([]);
    expect(catalog().chats).toEqual([]);
    expect(computer.calls.filter(call => call.op === "archive")).toHaveLength(1);
    expect(computer.calls.find(call => call.op === "receipt")).toMatchObject({ operation: id });
    const reads = () => computer.calls.filter(call => call.op === "read").length;
    const before = reads();
    await vi.advanceTimersByTimeAsync(9000);
    expect(reads()).toBe(before);
  } finally { vi.useRealTimers(); }
});

it("keeps what it showed while the computer is away and refuses commands", async () => {
  computer.status(false);
  expect(view.feed).toMatchObject({ online: false, threads: [{ device: "Office" }] });
  await expect(command({ kind: "send", id: "chat-1", text: "Hello?" })).rejects.toThrow("offline");
});
