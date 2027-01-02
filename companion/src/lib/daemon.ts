// Requests to an Agent, over whichever link this device has. Both the phone and the desktop use it,
// so they share the replay after a lost connection and the check for unfinished changes.
import type { Link } from "./relay";

/** Where the computer sends notifications for this device. */
export type Subscription = { endpoint: string; keys: { auth: string; p256dh: string } };
export type Workspace = { id: string; project: string; main: number; name: string; git: boolean; managed: boolean; writable?: boolean;
  branch?: string | null };
export type SharedWorktree = {
  id: string; project: string; branch: string; managed: boolean; dirty: boolean; ahead: boolean | null;
};
export type HostMode = "agent" | "ask" | "build";
export type Chat = { id: string; title: string; project: number; workspace?: string; provider: string; running: boolean; waiting: boolean;
  outcome?: string; updated: string; turn: string | null; requests: Decision[] };
export type Catalog = {
  /** Release of the running daemon, not the protocol version. Absent on older Agents. */
  daemonVersion?: string;
  receipts?: boolean;
  agents?: boolean;
  modes?: boolean;
  models?: Record<string, string[]>;
  defaultModels?: Record<string, string>;
  modelNames?: Record<string, Record<string, string>>;
  efforts?: Record<string, Record<string, string[]>>;
  fastModels?: Record<string, string[]>;
  continueChat?: boolean;
  refreshModels?: boolean;
  pickerQuota?: boolean;
  archive?: boolean;
  refreshFile?: boolean;
  outline?: boolean;
  /** Folders, moves and transfers, which the desktop Explorer needs. */
  explorer?: boolean;
  images?: boolean;
  language?: boolean;
  pushKey?: string;
  approve?: boolean;
  projects: string[]; providers: string[]; edit: boolean; chats: Chat[]; count: number;
  protocol?: number; instance?: string; sequence?: number; workspaces?: Workspace[]; files?: "none" | "read" | "write";
  execution?: { terminal: boolean; tasks: string[] };
  git?: { commit: boolean; merge: boolean; publish: boolean; sync?: boolean; discard?: boolean; worktrees?: boolean };
  access?: "phone" | "chat" | "edit" | "full";
};

export function daemonVersionWarning(daemon: string | undefined, local: string) {
  const remote = typeof daemon === "string" && daemon.trim().replace(/^v/i, "");
  const current = local.trim().replace(/^v/i, "");
  if (!remote || !current || remote === current) return null;
  return `Version mismatch: remote daemon v${remote}, this device v${current}. Some features may not work.`;
}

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
type Includes = { ruleCount?: number; skillCount?: number | null };
export type HistoryPart =
  | { kind: "message"; text: string }
  | { kind: "thought" }
  | { kind: "tool"; toolKind: string; status: string };
export type HistoryRow = Includes & {
  user: boolean; text: string;
  /** Optional on older Agents and for chat-only companion links. */
  index?: number; parts?: HistoryPart[];
};
export type History = {
  history: HistoryRow[];
  before: number;
  turn: string | null;
  queue?: { turn: string; text: string; failed?: boolean }[];
  outcome?: { status: string; message: string } | null;
};
export type PermissionChoice = "once" | "deny" | "allowTurn" | "alwaysProject" | "never";
/** `choices` is missing on an older computer, which only knows once and deny. */
export type Decision = { id: string; kind: "permission"; canAllow: boolean; choices?: PermissionChoice[]; title: string; preview: string }
  | { id: string; kind: "question"; questions: { question: string; options?: string[]; multiSelect?: boolean }[] };
export type Live = Includes & {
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
  notifications: [{ subscription: Subscription | null }, unknown];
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
  newFolder: [FileName, unknown];
  movePath: [FileName & { destination: string; replace: boolean }, unknown];
  removePath: [FileName, unknown];
  stat: [FileName, { exists: boolean; folder: boolean; size: number }];
  fileIndex: [{ workspace: string }, { files: string[]; truncated: boolean }];
  download: [FileName & { offset: number }, { data: string; size: number; revision: string }];
  /** One piece of a file. Without data, the computer forgets the upload. */
  upload: [{ upload: string; offset: number; data?: string }, unknown];
  place: [FileName & { upload: string; size: number; sha256: string; replace: boolean }, unknown];
  search: [{ workspace: string; query: string; content: boolean }, { matches: Entry[]; truncated: boolean }];
  changes: [{ workspace: string }, Entry[]];
  diff: [FileName, string];
  attention: [Record<string, never>, { count: number }];
  worktrees: [Record<string, never>, SharedWorktree[]];
  list: [{ offset?: number }, Catalog];
  models: [{ provider: string }, { refreshed: boolean }];
  pickerQuota: [{ provider: string }, {
    measuredAt: number; paidOverage: boolean;
    exhausted: { id: string; label: string; resetsAt: number | null; resetDate?: string | null }[];
  }];
  create: [{ project: number; provider: string; workspace?: string; source?: string }, { chat: string }];
  read: [{ chat: string; before?: number }, History];
  live: [{ chat: string; turn: string; offset: number }, Live | null];
  send: [{ chat: string; text: string; turn: string; mode?: HostMode; model?: string; thinking?: string; queue?: boolean; images?: string[]; fast?: boolean }, { turn: string; queued?: boolean }];
  cancel: [{ chat: string; turn: string; queued?: boolean }, { stopped: boolean }];
  archive: [{ chat: string }, { archived: boolean }];
  permission: [{ chat: string; turn: string; request: string; choice: PermissionChoice }, unknown];
  question: [{ chat: string; turn: string; request: string; answers: (string | null)[] }, unknown];
};

/** Nobody knows whether the computer ran this. Never repeat it without asking. */
export class Unanswered extends Error {}

/** `peer` names the two devices. Unfinished changes are remembered under it. */
export function connectDaemon(
  link: Link, peer: string,
  events: { status: (label: string, connected: boolean) => void; changed: (changes: Change[]) => void; recovery?: (rows: Recovery[]) => void },
) {
  // A new object for every connection, so late answers to an earlier one are ignored.
  let connection: object | undefined;
  let counter = 0;
  let cursor: Cursor | undefined;
  let stopped = false;
  type Part = { token: string; offset: number; text: string; more: boolean };
  const calls = new Map<number, {
    resolve: (value: unknown) => void;
    reject: (error: Error, answered?: boolean) => void;
    retry?: () => void;
    transfer?: { token: string; content: string };
  }>();
  const journal = "ce-ade.pending." + peer + ".";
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
    const current = connection;
    if (!current || !receipts || stopped) return;
    for (const [operation, row] of unresolved) {
      if (connection !== current || stopped) return;
      if (row.status === "completed" || row.status === "rejected") continue;
      try {
        const { status } = await call("receipt", { operation });
        if (connection !== current || stopped || unresolved.get(operation) !== row) continue;
        row.status = ["pending", "completed", "rejected", "interrupted", "missing"].includes(status) ? status : "unavailable";
        if (status === "completed") reset();
      } catch {
        if (connection !== current || stopped) return;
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
  function opened() {
    const current = connection = {};
    if (restored) void reconcile();
    for (const pending of calls.values()) pending.retry?.();
    if (cursor) void call("resume", cursor).then(reply => {
      if (connection !== current) return;
      if (reply.reset) {
        cursor = { instance: reply.instance, sequence: reply.sequence };
        reset();
      } else reply.events.forEach(batch);
    }).catch(() => { if (connection === current) reset(); });
  }
  function closed() {
    connection = undefined;
    for (const pending of calls.values()) if (!pending.retry || stopped)
      pending.reject(Error("Connection lost. Review the workspace before retrying."));
  }
  function receive(value: unknown) {
    const current = connection;
    if (!current || !value || typeof value !== "object") return;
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
      void link.send({ id: packet.id, request })
        .catch(() => { if (connection === current && calls.has(packet.id)) call.reject(Error("Transfer interrupted.")); });
    } else if (call.transfer) call.reject(Error("Transfer interrupted. Refresh the workspace."));
    else call.resolve(packet.result);
  }
  function call<K extends keyof Actions>(op: K, params: Actions[K][0], operation?: string): Promise<Actions[K][1]> {
      if (!connection) return Promise.reject(Error("Reconnect to the computer first."));
      if (calls.size >= 32) return Promise.reject(Error("Connection busy. Retry in a moment."));
      const id = ++counter;
      const mutation = !!cursor && ["create","send","cancel","archive","permission","question","save","newFile","moveFile","removeFile",
        "newFolder","movePath","removePath","place","launch","control","integrate"].includes(op);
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
        // The Agent allows 90 seconds for a provider to start and enumerate models.
        const timer = setTimeout(() => fail(Error(op === "models"
          ? "Model discovery timed out. Check the provider on the Agent and refresh models."
          : "No reply from the host. Review the workspace before retrying.")), op === "models" ? 100_000 : 25_000);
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
        const fail = (error: Error, answered = false) => {
          finish(answered);
          reject(answered || !mutation ? error : new Unanswered(error.message));
        };
        const send = () => {
          const current = connection;
          const bulk = ["list", "read", "live", "entries", "openFile", "refreshFile", "search", "fileIndex", "inspect", "changes", "diff", "review", "runs"].includes(op);
          const failed = (error: unknown) => {
            if (connection === current && calls.has(id)) fail(error instanceof Error ? error : Error(String(error)));
          };
          void link.send({ id, request, ...(bulk && { parts: 1 }) }).catch(error => {
            // A connection can be gone a moment before its status says so. The computer runs each
            // operation once, so a change waits for the next connection, which sends it again.
            if (mutation) setTimeout(failed, 5000, error);
            else failed(error);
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
        send();
      });
  }
  function start() {
    stopped = false;
    const stop = link.start({
      status(label, connected) {
        if (connected !== !!connection) (connected ? opened : closed)();
        events.status(label, connected);
      },
      packet: receive,
    });
    return () => {
      stopped = true;
      stop();
      for (const pending of calls.values()) pending.reject(Error("Disconnected."));
    };
  }
  return { start, call, acknowledge, reconcile, peer };
}

export type Daemon = ReturnType<typeof connectDaemon>;
