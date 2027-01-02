// One paired computer, as the phone's views show it. The views speak in projects, chats and
// commands. Everything here comes from that computer's daemon, which also checks every request.
import { connectDaemon, Unanswered, type Catalog as Shared, type Change, type Chat as Row, type Decision, type History, type Live, type PermissionChoice, type Recovery, type Session } from "./daemon";
import type { Catalog, Chat, Inference, Message, Request } from "./catalog";
import { identity, relayLink, type Computer, type Link } from "./relay";

type Address = { device: string; thread: string };
export type Transcript = { surface: string; title: string; messages: Message[]; catalog?: Catalog; remote?: boolean };
export type Feed = {
  /** The computer, by its public ID. */
  me: string;
  online: boolean;
  refreshModels?: (provider: string, force?: boolean) => Promise<void>;
  peers: { device: string; session: string }[];
  threads: (Address & Transcript)[];
  commands: (Address & { id: string; status: "submitted" | "rejected" | "uncertain" })[];
};
export type MobileClient = {
  prepare(address: Address, value: Request | string): Promise<(() => Promise<void>) & { id: string }>;
};
export type View = {
  feed: Feed;
  /** What the connection does, in words. */
  status: string;
  /** Missing until this device could start the connection. */
  session?: Session;
  shared?: Shared;
  /** Changes to files, Git or runs that may not have finished. Those to chats show in the chat. */
  recovery: Recovery[];
};

type Watch = {
  /** How many messages the view shows. */
  limit: number;
  messages?: Message[];
  before: number;
  turn: string | null;
  live?: Live;
  queue: NonNullable<History["queue"]>;
  /** There is something new. `stale` also covers the saved messages. */
  dirty: boolean;
  stale: boolean;
  reading?: Promise<void>;
};

const thread = "workspace";
/** The computer decides which answers this device may give. */
const answers = (request: Extract<Decision, { kind: "permission" }>): PermissionChoice[] =>
  request.choices ?? (request.canAllow ? ["once", "deny"] : ["deny"]);
const rowsKept = 500;
/** The projects and attention tabs each keep one chat open. */
const watchedChats = 2;
const conversation = ["create", "send", "cancel", "archive", "permission", "question"];
const modes = [
  { id: "agent", label: "Agent" }, { id: "ask", label: "Ask · read only" },
  { id: "build", label: "Build the plan" },
];
const text = (error: unknown) => error instanceof Error ? error.message : String(error);

export function openComputer({ computer, name, update, link }: {
  computer: Computer; name: string; update: (view: View) => void;
  /** Only tests bring their own. */
  link?: Link;
}) {
  const listeners: Session["listeners"] = new Set();
  const watched = new Map<string, Watch>();
  // A new chat whose first message did not arrive gets the text back in its input.
  const unsent = new Map<string, { draft?: string; error: string }>();
  const issued = new Map<string, Request["kind"]>();
  const results: Record<string, string> = {};
  let commands: Feed["commands"] = [];
  let rows: Row[] = [];
  const seenKey = "companion.seen." + computer.owner;
  const seen = new Map<string, string>();
  let shared: Shared | undefined;
  let recovery: Recovery[] = [];
  let client: Session["client"] | undefined;
  let status = "Connecting…", online = false, closed = false;
  const probes = new Map<string, { loading: boolean; modelError?: string }>();
  let listing: Promise<void> | undefined;
  let version = 0, listStale = false, listAll = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stop: (() => void) | undefined;

  function publish() {
    if (closed || !client) return;
    update({
      status, shared, recovery, session: { client, listeners, online },
      feed: {
        me: computer.owner, online, commands, peers: [{ device: computer.name, session: computer.owner }],
        refreshModels: shared?.refreshModels ? refreshModels : undefined,
        threads: shared ? [{ device: computer.name, thread, surface: "Projects", title: computer.name, messages: [], catalog: catalog(shared) }] : [],
      },
    });
  }

  function catalog(from: Shared): Catalog {
    const spaces = from.workspaces ?? [];
    return {
      version: 2, daemonVersion: from.daemonVersion, seen: ++version, canQueue: true, modes, results,
      access: { create: true, send: true, decide: true, stop: true, archive: from.archive === true },
      providers: from.providers.map(id => {
        const models = from.models?.[id] ?? [];
        const current = from.defaultModels?.[id];
        return {
          id, label: id, defaultThinking: null, ...probes.get(id),
          defaultModel: current && models.includes(current) ? current : "",
          models: models.map(model => ({ id: model, label: from.modelNames?.[id]?.[model] || model })),
        };
      }),
      // The computer calls every original folder "Main".
      projects: spaces.flatMap((space, index) => space.managed ? []
        : [{ id: space.id, name: from.projects[index]?.split(/[\\/]/).at(-1) || space.name, agents: from.providers }]),
      chats: rows.flatMap(row => {
        const space = spaces.find(space => space.id === row.workspace);
        const main = space && spaces[space.main];
        return main ? [chat(row, main.id, space.managed ? space.name : undefined)] : [];
      }),
    };
  }

  function saveSeen() {
    try { localStorage.setItem(seenKey, JSON.stringify([...seen])); } catch { /* Session only. */ }
  }

  // The Host reports outcomes, not read receipts. Baseline only the first catalog
  // on this device, then compare the Host's timestamps, not the phone's clock.
  function syncSeen(found: Map<string, Row>) {
    if (!shared) {
      let saved: unknown;
      try { saved = JSON.parse(localStorage.getItem(seenKey) ?? "null"); } catch { /* Start fresh. */ }
      if (!Array.isArray(saved)) {
        for (const row of found.values()) {
          if (!row.turn && row.outcome === "done") seen.set(row.id, row.updated);
        }
        saveSeen();
        return;
      }
      for (const pair of saved) {
        if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string") seen.set(pair[0], pair[1]);
      }
    }
    const before = seen.size;
    for (const [id, updated] of seen) {
      const row = found.get(id);
      if (!row || row.turn || row.updated !== updated) seen.delete(id);
    }
    if (seen.size !== before) saveSeen();
  }

  function chatStatus(row: Row) {
    if (row.turn) return "running";
    if (!row.outcome) return "idle";
    if (row.outcome === "done") return seen.get(row.id) === row.updated ? "done" : "attention";
    return row.outcome === "cancelled" ? "cancelled" : "failure";
  }

  function chat(row: Row, project: string, worktree?: string): Chat {
    const watch = watched.get(row.id), note = unsent.get(row.id);
    const live = watch?.live;
    const messages = watch?.messages && [...watch.messages,
      ...(live ? [{ role: "user", text: live.prompt }, ...(live.text ? [{ role: row.provider, text: live.text }] : [])] : [])];
    const stuck = watch?.queue.some(item => item.failed);
    return {
      id: row.id, project, worktree, agent: row.provider, title: row.title, updated: Date.parse(row.updated) || 0,
      status: chatStatus(row),
      stopTurn: row.turn ?? undefined,
      actions: row.requests.map(request => request.kind === "permission" ? {
        id: request.id, kind: "approval", title: request.title, choices: answers(request),
        body: [request.preview, !request.canAllow && "Allow this on the computer. This device can only deny it."].filter(Boolean).join("\n\n"),
      } : {
        id: request.id, kind: "question", title: "Question", body: "",
        questions: request.questions.map((question, index) => ({
          id: String(index), question: question.question, multiSelect: !!question.multiSelect,
          options: (question.options ?? []).map(label => ({ label, recommended: false })),
        })),
      }),
      messages, more: !!watch?.messages && (watch.before > 0 || messages!.length > watch.limit),
      queue: watch?.queue.map(item => ({ id: item.turn, text: item.text })),
      draft: note?.draft,
      error: note?.error ?? (stuck ? "A queued message may not have arrived. Check the chat, then cancel that message to continue." : undefined),
    };
  }

  // The Host updates its cache and returns only a flag. Read the catalog again
  // even on failure, since a provider may have been removed on the computer.
  async function refreshModels(provider: string, force = false) {
    if (closed || !online || !client || !shared?.refreshModels || !shared.providers.includes(provider)) return;
    const previous = probes.get(provider);
    if (previous && (!force || previous.loading)) return;
    const probe = { loading: true };
    probes.set(provider, probe);
    publish();
    let modelError: string | undefined;
    try {
      const { refreshed } = await client.call("models", { provider });
      if (!refreshed) modelError = "No models reported. Check the provider on the desktop and try again.";
    } catch (error) {
      modelError = text(error);
    }
    if (closed || probes.get(provider) !== probe) return;
    await refresh();
    if (closed || probes.get(provider) !== probe) return;
    if (listStale) modelError ??= "Could not load the updated models. Try again.";
    probes.set(provider, { loading: false, modelError });
    publish();
  }

  // One read at a time. Changes that arrive meanwhile are read together afterwards.
  async function refresh(all = false) {
    listStale = true;
    listAll ||= all;
    if (!client || !online) return;
    return listing ??= readCatalog(client);
  }
  async function readCatalog(client: Session["client"]) {
    try {
      while (listStale && online) {
        listStale = false;
        const first = await client.call("list", {});
        const complete = listAll || first.count !== shared?.count || first.chats.length === first.count;
        listAll = false;
        const found = new Map(first.chats.map(row => [row.id, row]));
        if (!complete) for (const row of rows) if (!found.has(row.id)) found.set(row.id, row);
        for (let offset = first.chats.length; complete && offset < Math.min(first.count, rowsKept);) {
          const page = await client.call("list", { offset });
          if (!page.chats.length) break;
          for (const row of page.chats) if (!found.has(row.id)) found.set(row.id, row);
          offset += page.chats.length;
        }
        if (closed) return;
        syncSeen(found);
        shared = first;
        for (const id of probes.keys()) if (!first.providers.includes(id)) probes.delete(id);
        rows = [...found.values()];
        // Another device or a recovered archive can remove a watched chat. Don't
        // keep retrying its history, or mistake a partial first page for removal.
        if (complete) for (const id of watched.keys()) if (!found.has(id)) watched.delete(id);
        publish();
      }
    } catch {
      listStale = listAll = true;
      again();
    } finally { listing = undefined; }
  }
  function again() {
    clearTimeout(retry);
    if (!closed) retry = setTimeout(() => { if (online) { void refresh(); follow(); void client?.reconcile(); } }, 3000);
  }

  function follow() {
    for (const [id, watch] of watched) if (watch.dirty) void drain(id, watch).catch(again);
  }
  function drain(id: string, watch: Watch) {
    return watch.reading ??= read(id, watch).catch(error => {
      watch.dirty = watch.stale = true;
      throw error;
    }).finally(() => { watch.reading = undefined; });
  }
  async function read(id: string, watch: Watch) {
    while (client && watch.dirty && watched.get(id) === watch) {
      watch.dirty = false;
      if (watch.stale) {
        watch.stale = false;
        const page = await client.call("read", { chat: id });
        watch.queue = page.queue ?? [];
        // A change to the queue leaves the current answer and earlier pages alone.
        if (!watch.messages || !page.turn || watch.turn !== page.turn) {
          Object.assign(watch, { messages: page.history.map(message), before: page.before, turn: page.turn });
          if (watch.live?.turn !== page.turn) watch.live = undefined;
        }
      }
      while (watch.before && watch.messages!.length < watch.limit) {
        const page = await client.call("read", { chat: id, before: watch.before });
        watch.messages = [...page.history.map(message), ...watch.messages!];
        watch.before = Math.min(page.before, watch.before - 1);
      }
      if (watch.turn) {
        const known = watch.live?.turn === watch.turn ? watch.live : undefined;
        const part = await client.call("live", { chat: id, turn: watch.turn, offset: known?.offset ?? 0 });
        if (!part) watch.dirty = watch.stale = true;
        else {
          watch.live = known ? { ...part, prompt: known.prompt, text: known.text + part.text } : part;
          watch.dirty ||= part.more;
        }
      }
      publish();
    }
  }
  const message = ({ user, text }: History["history"][number]): Message => ({ role: user ? "user" : "agent", text });

  async function watch(id: string, limit: number) {
    const row = rows.find(item => item.id === id);
    const unread = row && chatStatus(row) === "attention";
    const known = watched.get(id) ?? { limit, before: 0, turn: null, queue: [], dirty: true, stale: true };
    if (unread) known.stale = true;
    // The newest comes last.
    watched.delete(id);
    watched.set(id, known);
    for (const old of [...watched.keys()].slice(0, -watchedChats)) watched.delete(old);
    known.limit = limit;
    known.dirty = true;
    await drain(id, known);
    // Only an explicit read of this completion counts, not follow() updating a cached chat.
    if (!unread || closed || known.turn || known.stale || watched.get(id) !== known ||
        (typeof document !== "undefined" && document.hidden)) return;
    const current = rows.find(item => item.id === id);
    if (current && current.updated === row.updated && chatStatus(current) === "attention") {
      seen.set(id, current.updated);
      saveSeen();
      publish();
    }
  }
  function touch(id: string) {
    const watch = watched.get(id);
    if (!watch) return;
    watch.dirty = watch.stale = true;
    follow();
  }

  function changed(changes: Change[]) {
    for (const listener of listeners) listener(changes);
    const reset = changes.some(change => change.reset);
    if (reset || changes.some(change => change.list)) void refresh(reset);
    for (const [id, watch] of watched) {
      const change = changes.find(change => change.reset || change.changed === id);
      if (!change) continue;
      watch.dirty = true;
      watch.stale ||= reset || change.history || !watch.turn;
    }
    follow();
  }

  function finish(id: string, result: Feed["commands"][number]["status"]) {
    commands = [{ id, status: result, device: computer.name, thread }, ...commands.filter(command => command.id !== id).slice(0, 127)];
    publish();
  }
  function recovered(list: Recovery[]) {
    recovery = list.filter(row => !conversation.includes(row.action));
    for (const row of list) {
      if (recovery.includes(row) || row.status === "checking") continue;
      if (row.status === "pending" || row.status === "unavailable") { again(); continue; }
      // The chat itself shows what became of these, so nobody has to dismiss them.
      client?.acknowledge(row.operation);
      const kind = issued.get(row.operation);
      if (!kind || kind === "create") continue;
      if (row.status === "missing") results[row.operation] = "error:The computer did not get this. Try again.";
      if (row.status !== "interrupted") finish(row.operation, row.status === "completed" ? "submitted" : "rejected");
    }
    publish();
  }

  async function send(id: string, message: string, inference?: Inference, operation?: string) {
    const running = rows.find(row => row.id === id)?.turn;
    await client!.call("send", {
      chat: id, text: message, turn: crypto.randomUUID(), mode: (inference?.mode ?? "agent") as "agent",
      ...(inference?.model && { model: inference.model }), ...(running && { queue: true }),
    }, operation);
    unsent.delete(id);
    touch(id);
  }
  async function perform(value: Request, operation: string): Promise<string | void> {
    if (!client) return;
    const row = "id" in value ? rows.find(row => row.id === value.id) : undefined;
    switch (value.kind) {
      case "send": return send(value.id, value.text, value.inference, operation);
      case "create": {
        const project = shared?.workspaces?.findIndex(space => space.id === value.project) ?? -1;
        if (project < 0) throw Error("This project is no longer shared.");
        const { chat } = await client.call("create", { project, provider: value.agent, workspace: value.project }, operation);
        await send(chat, value.text, value.inference).catch(error => unsent.set(chat, error instanceof Unanswered
          ? { error: "The connection was lost while sending. Check whether the agent started." }
          : { draft: value.text, error: "The message was not sent. " + text(error) }));
        await refresh();
        return chat;
      }
      case "stop": await client.call("cancel", { chat: value.id, turn: value.turn }, operation); return;
      case "archive": {
        if (shared?.archive !== true) break;
        if (!row || value.segment !== row.id) throw Error("This chat changed. Refresh before archiving.");
        if (row.running || row.turn || row.requests.length) throw Error("Resolve active work before archiving.");
        if (watched.get(value.id)?.queue.length) throw Error("Cancel queued messages before archiving.");
        const reply = await client.call("archive", { chat: value.id }, operation);
        if (reply?.archived !== true) throw Error("Could not archive chat. Refresh and try again.");
        watched.delete(value.id);
        unsent.delete(value.id);
        rows = rows.filter(item => item.id !== value.id);
        // The receipt is final. Don't keep the view waiting on another round trip.
        void refresh();
        return;
      }
      case "queue":
        if (value.action !== "cancel") break;
        await client.call("cancel", { chat: value.id, turn: value.item, queued: true }, operation);
        return touch(value.id);
      case "decide": {
        const request = row?.requests.find(request => request.id === value.action);
        if (!row?.turn || !request) throw Error("This was already answered.");
        const about = { chat: value.id, turn: row.turn, request: request.id };
        if (request.kind === "question") {
          const answers = request.questions.map((_, index) => {
            const answer = value.answers?.find(answer => answer.id === String(index));
            return [...(answer?.selected ?? []), answer?.other].filter(Boolean).join(", ") || null;
          });
          await client.call("question", { ...about, answers }, operation);
        } else {
          const choice = answers(request).find(choice => choice === value.choice);
          if (!choice) break;
          await client.call("permission", { ...about, choice }, operation);
        }
        return refresh();
      }
    }
    throw Error("Do this on the computer.");
  }
  async function run(value: Request, id: string) {
    issued.set(id, value.kind);
    try {
      const made = await perform(value, id);
      if (made) results[id] = made;
      finish(id, "submitted");
    } catch (error) {
      if (error instanceof Unanswered) {
        // The computer may already have told us what became of it.
        if (!commands.some(command => command.id === id)) finish(id, "uncertain");
        return;
      }
      results[id] = "error:" + text(error);
      finish(id, "rejected");
    }
  }

  const mobile: MobileClient = {
    async prepare(_, value) {
      const id = crypto.randomUUID();
      let sent = false;
      return Object.assign(async () => {
        if (sent) return;
        if (closed || !client || !online) throw Error("The computer is offline.");
        if (typeof value === "string") throw Error("Update Companion.");
        if (value.kind === "read") return watch(value.id, value.limit);
        sent = true;
        void run(value, id);
      }, { id });
    },
  };

  void (async () => {
    const carrier = link ?? relayLink(await identity(), name, computer);
    if (closed) return;
    client = connectDaemon(carrier, computer.owner, {
      changed, recovery: recovered,
      status(label, connected) {
        const opened = connected && !online;
        status = label;
        online = connected;
        if (!online) probes.clear();
        publish();
        if (!opened) return;
        void refresh(!shared);
        follow();
      },
    });
    stop = client.start();
  })().catch(() => {
    if (closed) return;
    status = "Use HTTPS and allow this website to store data on the device.";
    update({ status, recovery, feed: { me: computer.owner, online, commands, peers: [], threads: [] } });
  });

  return {
    client: mobile,
    stop() {
      closed = true;
      clearTimeout(retry);
      stop?.();
    },
  };
}
