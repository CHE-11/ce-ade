import { relayClient, type Computer, type ComputerLink, type Identity, type TestTransport } from "./relay";

export type Server = { origin: string; computer: Computer };
export type Invitation = Server & { token: string };
export type Workspace = { id: string; project: string; main: number; name: string; git: boolean; managed: boolean; writable?: boolean };
export type HostMode = "agent" | "ask" | "plan" | "build";
export type Chat = { id: string; title: string; project: number; workspace?: string; provider: string; running: boolean; waiting: boolean; outcome?: string };
export type Catalog = {
  receipts?: boolean;
  agents?: boolean;
  modes?: boolean;
  models?: Record<string, string[]>;
  refreshFile?: boolean;
  outline?: boolean;
  language?: boolean;
  pushKey?: string;
  approve?: boolean;
  projects: string[]; providers: string[]; edit: boolean; chats: Chat[]; count: number;
  protocol?: number; instance?: string; sequence?: number; workspaces?: Workspace[]; files?: "none" | "read" | "write";
  execution?: { terminal: boolean; tasks: string[] };
  git?: { commit: boolean; merge: boolean; publish: boolean; sync?: boolean; discard?: boolean };
};
export type Integration = { kind: "stage"; path: string; revision: string } | { kind: "unstage" | "stageDeletion"; path: string }
  | { kind: "commit"; message: string } | { kind: "merge" | "publish" | "fetch" | "pull" | "discard" };
export type Review = {
  revision: string; target: string; branch: string; staged: string; committed: string;
  commit: boolean; publish: boolean; merge: boolean;
  sync?: boolean; incoming?: string; discard?: boolean;
  deleted?: string[]; stagedDeletions?: string[];
};
export type Runs = {
  tasks: { name: string; command: string; revision: string }[];
  runs: { id: string; task: string | null; mine: boolean; text: string; exit: number | null }[];
};
export type Control = { kind: "take" | "interrupt" | "stop" } | { kind: "input"; text: string } | { kind: "resize"; rows: number; cols: number };
export type Document = { text: string; revision: string };
export type Entry = { path: string; directory?: boolean; line?: number; preview?: string; status?: string };
type FileName = { workspace: string; path: string };
type Version = FileName & { revision: string };
export type History = {
  history: { user: boolean; text: string }[];
  before: number;
  turn: string | null;
  queue?: { turn: string; text: string; failed?: boolean }[];
  outcome?: { status: string; message: string } | null;
};
type Decision = { id: string; kind: "permission"; canAllow: boolean; title: string; preview: string }
  | { id: string; kind: "question"; questions: { question: string; options?: string[]; multiSelect?: boolean }[] };
export type Live = {
  turn: string; prompt: string; tool: string; text: string; offset: number; more: boolean; requests: Decision[];
};
export type Change = { changed: string; list: boolean; history: boolean; files?: boolean; reset?: boolean };
type Cursor = { instance: string; sequence: number };
type Batch = Cursor & { changes: Change[] };
type ReceiptStatus = "pending" | "completed" | "rejected" | "interrupted" | "missing";
export type Recovery = { operation: string; action: string; status: ReceiptStatus | "checking" | "unavailable" };
export type Session = { client: Daemon; listeners: Set<(changes: Change[]) => void>; online: boolean };
type Actions = {
  receipt: [{ operation: string }, { status: ReceiptStatus }];
  notifications: [{ subscription: import("./web-push").Subscription | null }, unknown];
  review: [{ workspace: string }, Review];
  integrate: [{ workspace: string; revision: string; action: Integration }, unknown];
  runs: [{ workspace: string }, Runs];
  launch: [{ workspace: string; task?: string; revision?: string }, { id: string }];
  control: [{ workspace: string; run: string; action: Control }, unknown];
  resume: [Cursor, Cursor & { reset: boolean; events: Batch[] }];
  entries: [FileName, Entry[]];
  openFile: [FileName, Document];
  refreshFile: [Version, Document | null];
  inspect: [Version & { tool: "outline" | "diagnostics" | "format" }, import("./host-format").Inspection];
  save: [Version & { text: string }, { revision: string }];
  newFile: [FileName, unknown];
  moveFile: [Version & { destination: string }, unknown];
  removeFile: [Version, unknown];
  search: [{ workspace: string; query: string; content: boolean }, { matches: Entry[]; truncated: boolean }];
  changes: [{ workspace: string }, Entry[]];
  diff: [FileName, string];
  list: [{ offset?: number }, Catalog];
  create: [{ project: number; provider: string; workspace?: string }, { chat: string }];
  read: [{ chat: string; before?: number }, History];
  live: [{ chat: string; turn: string; offset: number }, Live | null];
  send: [{ chat: string; text: string; turn: string; mode?: HostMode; model?: string; queue?: boolean }, { turn: string; queued?: boolean }];
  cancel: [{ chat: string; turn: string; queued?: boolean }, { stopped: boolean }];
  permission: [{ chat: string; turn: string; request: string; choice: "once" | "deny" }, unknown];
  question: [{ chat: string; turn: string; request: string; answers: (string | null)[] }, unknown];
};

export function validServer(server: Server, development?: TestTransport): boolean {
  const { origin, computer } = server;
  const local = origin === "http://127.0.0.1:1425" && !!development?.loopback;
  return (local || (typeof origin === "string" && origin.startsWith("https://") && new URL(origin).origin === origin))
    && typeof computer?.owner === "string" && /^[a-f0-9]{64}$/.test(computer.owner)
    && typeof computer.key === "string" && /^B[A-Za-z0-9+/]{86}=$/.test(computer.key)
    && typeof computer.name === "string";
}

export function invitation(value: string, development?: TestTransport): Invitation {
  try {
    const input = value.trim();
    if (input.length <= 1200 && input.startsWith("ce-ade-v1.")) {
      const [origin, owner, key, token] = JSON.parse(atob(input.slice(10).replaceAll("-", "+").replaceAll("_", "/")));
      const server = { origin, computer: { owner, key, name: "Server" } };
      if (validServer(server, development) && typeof token === "string" && /^[\w-]{43}$/.test(token)) {
        return { ...server, token };
      }
    }
  } catch { /* Never echo a token in an error. */ }
  throw Error("Paste the full token printed by the server.");
}

export function connectDaemon(
  server: Server | Invitation, self: Identity, name: string,
  events: { status: (label: string, connected: boolean) => void; paired: (server: Server) => void; changed: (changes: Change[]) => void;
    recovery?: (rows: Recovery[]) => void },
  development?: TestTransport,
) {
  let connection: ComputerLink | undefined;
  let counter = 0;
  let cursor: Cursor | undefined;
  let stopped = false;
  type Part = { token: string; offset: number; text: string; more: boolean };
  const calls = new Map<number, {
    resolve: (value: unknown) => void;
    reject: (error: Error, answered?: boolean) => void;
    retry?: (link: ComputerLink) => void;
    transfer?: { token: string; content: string };
  }>();
  const journal = "ce-ade.pending." + server.computer.owner + "." + self.id + ".";
  const unresolved = new Map<string, Recovery>();
  let receipts = false;
  let restored = false;
  function notify() { events.recovery?.([...unresolved.values()]); }
  function acknowledge(operation: string) {
    const row = unresolved.get(operation);
    if (!row || row.status === "checking" || row.status === "pending") return true;
    try { localStorage.removeItem(journal + operation); }
    catch { return false; }
    unresolved.delete(operation);
    notify();
    return true;
  }
  async function reconcile() {
    const link = connection;
    if (!link || !receipts || stopped) return;
    for (const [operation, row] of unresolved) {
      if (connection !== link || stopped) return;
      if (row.status === "completed" || row.status === "rejected") continue;
      try {
        const { status } = await call("receipt", { operation });
        if (link !== connection || stopped || unresolved.get(operation) !== row) continue;
        row.status = ["pending", "completed", "rejected", "interrupted", "missing"].includes(status) ? status : "unavailable";
        if (status === "completed") reset();
      } catch {
        if (link !== connection || stopped) return;
        row.status = "unavailable";
      }
      notify();
    }
  }
  function restore() {
    if (restored || !receipts) return;
    // Record only identifiers and action names. Never persist the payload or
    // send a new command to discover whether a previous one succeeded.
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(journal)) continue;
      const operation = key.slice(journal.length);
      const action = localStorage.getItem(key);
      if (action && /^[a-f0-9-]{36}$/.test(operation)) {
        unresolved.set(operation, { operation, action, status: "checking" });
      }
    }
    restored = true;
    notify();
    void reconcile();
  }
  function reset() {
    events.changed([{ changed: "", list: true, history: true, files: true, reset: true }]);
  }
  function batch(event: Batch) {
    if (cursor && event.instance) {
      if (cursor.instance === event.instance && event.sequence <= cursor.sequence) return;
      if (cursor.instance !== event.instance || cursor.sequence + 1 !== event.sequence) reset();
      cursor = { instance: event.instance, sequence: event.sequence };
    }
    events.changed(event.changes);
  }
  const { origin, computer } = server;
  const relay = relayClient({
    self, name, development, origin, computer,
    daemonToken: "token" in server ? server.token : undefined,
    remember: peer => events.paired({ origin, computer: peer }),
    update: () => events.status(relay.state.status, !!connection),
    computers: {
      known: () => false,
      paired: () => { throw Error("Unexpected pairing request."); },
      open(link) {
        connection = link;
        if (restored) void reconcile();
        for (const pending of calls.values()) pending.retry?.(link);
        if (cursor) void call("resume", cursor).then(reply => {
          if (connection !== link) return;
          if (reply.reset) {
            cursor = { instance: reply.instance, sequence: reply.sequence };
            reset();
          } else reply.events.forEach(batch);
        }).catch(() => { if (connection === link) reset(); });
      },
      closed(link) {
        if (connection !== link) return;
        connection = undefined;
        for (const pending of calls.values()) if (!pending.retry || stopped)
          pending.reject(Error("Connection lost. Review the workspace before retrying."));
      },
      receive(link, value) {
        if (link !== connection || !value || typeof value !== "object") return;
        const packet = value as { id: number; result?: unknown; error?: string; part?: Part } & Batch;
        if (Array.isArray(packet.changes)) return batch(packet);
        const call = calls.get(packet.id);
        if (!call) return;
        if (typeof packet.error === "string") return call.reject(Error(packet.error), true);
        if (packet.part) {
          const { token, offset, text, more } = packet.part;
          const prior = call.transfer?.content ?? "";
          if (call.retry || typeof token !== "string" || token.length !== 36 ||
              (call.transfer && call.transfer.token !== token) || prior.length !== offset ||
              typeof more !== "boolean" || typeof text !== "string" || !text.length ||
              text.length > 32768 || (more && text.length !== 32768) || offset + text.length > 1048576)
            return call.reject(Error("Invalid host response. Refresh the workspace."));
          const content = prior + text;
          if (!more) {
            try { call.resolve(JSON.parse(content)); }
            catch { call.reject(Error("Incomplete host response. Refresh the workspace.")); }
            return;
          }
          call.transfer = { token, content };
          const request = { op: "nextPart", token, offset: content.length };
          void link.send({ id: packet.id, request }, () => connection === link && calls.has(packet.id))
            .catch(() => { if (connection === link && calls.has(packet.id)) call.reject(Error("Transfer interrupted.")); });
        } else if (call.transfer) call.reject(Error("Transfer interrupted. Refresh the workspace."));
        else call.resolve(packet.result);
      },
    },
  });
  function call<K extends keyof Actions>(op: K, params: Actions[K][0], operation?: string): Promise<Actions[K][1]> {
      const link = connection;
      if (!link) return Promise.reject(Error("Reconnect to the server first."));
      if (calls.size >= 32) return Promise.reject(Error("Connection busy. Retry in a moment."));
      const id = ++counter;
      const mutation = !!cursor && ["create","send","cancel","permission","question","save","newFile","moveFile","removeFile","launch","control","integrate"].includes(op);
      const command = { op, ...params };
      const mutationId = mutation ? operation ?? crypto.randomUUID() : undefined;
      const request = mutationId ? { op: "mutation", version: 1, operation: mutationId, request: command } : command;
      const tracked = receipts ? mutationId : undefined;
      if (tracked) {
        if (!restored) return Promise.reject(Error("Enable device storage and refresh the workspace before making changes."));
        if ([...unresolved.values()].some(row => row.action === op)) {
          return Promise.reject(Error("Review the previous " + op + " request before trying again."));
        }
        try { localStorage.setItem(journal + tracked, op); }
        catch { return Promise.reject(Error("Enable device storage before changing this workspace.")); }
      }
      return new Promise<Actions[K][1]>((resolve, reject) => {
        const timer = setTimeout(() => fail(Error("No reply from the host. Review the workspace before retrying.")), 25_000);
        const finish = (answered: boolean) => {
          clearTimeout(timer);
          calls.delete(id);
          if (!tracked) return;
          if (answered) {
            try { localStorage.removeItem(journal + tracked); } catch { /* Reconcile on next startup. */ }
          } else if (!stopped) {
            unresolved.set(tracked, { operation: tracked, action: op, status: "checking" });
            notify();
            void reconcile();
          }
        };
        const fail = (error: Error, answered = false) => { finish(answered); reject(error); };
        const send = (peer: ComputerLink) => {
          const bulk = ["list", "read", "live", "entries", "openFile", "refreshFile", "search", "inspect", "changes", "diff", "review", "runs"].includes(op);
          void peer.send({ id, request, ...(bulk && { parts: 1 }) }, () => connection === peer && calls.has(id)).catch(error => {
            if (connection === peer) fail(error);
          });
        };
        calls.set(id, { resolve: value => {
          finish(true);
          if (op === "list") {
            const catalog = value as Catalog;
            if (catalog.protocol === 1 && catalog.instance && typeof catalog.sequence === "number")
              cursor = { instance: catalog.instance, sequence: catalog.sequence };
            else cursor = undefined;
            receipts = !!cursor && catalog.receipts === true;
            try {
              // Node clients can run without a web storage implementation.
              if (typeof window === "undefined" && typeof localStorage === "undefined") receipts = false;
              restore();
            } catch {
              // Even looking up localStorage can throw. Keep listing and
              // reading available, but never start a mutation without recovery.
              restored = false;
            }
          }
          resolve(value as Actions[K][1]);
        }, reject: fail, retry: mutation ? send : undefined });
        send(link);
      });
  }
  function start() {
    stopped = false;
    const stop = relay.start();
    return () => {
      stopped = true;
      stop();
      for (const pending of calls.values()) pending.reject(Error("Disconnected."));
    };
  }
  return { start, call, acknowledge, reconcile, deviceId: self.id };
}

export type Daemon = ReturnType<typeof connectDaemon>;
