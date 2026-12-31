import { relayClient, type Computer, type ComputerLink, type Identity, type TestTransport } from "../../../../companion/src/lib/relay";

export type Server = { origin: string; computer: Computer };
export type Invitation = Server & { token: string };
export type Chat = { id: string; title: string; project: number; provider: string; running: boolean; waiting: boolean };
export type Catalog = { projects: string[]; providers: string[]; edit: boolean; chats: Chat[]; count: number };
export type History = {
  history: { user: boolean; text: string }[];
  before: number;
  turn: string | null;
  outcome?: { status: string; message: string } | null;
};
type Decision = { id: string; kind: "permission"; canAllow: boolean; title: string; preview: string }
  | { id: string; kind: "question"; questions: { question: string; options?: string[]; multiSelect?: boolean }[] };
export type Live = {
  turn: string; prompt: string; tool: string; text: string; offset: number; more: boolean; requests: Decision[];
};
export type Change = { changed: string; list: boolean; history: boolean };
type Actions = {
  list: [{ offset?: number }, Catalog];
  create: [{ project: number; provider: string }, { chat: string }];
  read: [{ chat: string; before?: number }, History];
  live: [{ chat: string; turn: string; offset: number }, Live | null];
  send: [{ chat: string; text: string; turn: string }, { turn: string }];
  cancel: [{ chat: string; turn: string }, { stopped: boolean }];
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
  events: { status: (label: string, connected: boolean) => void; paired: (server: Server) => void; changed: (changes: Change[]) => void },
  development?: TestTransport,
) {
  let connection: ComputerLink | undefined;
  let counter = 0;
  const calls = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const { origin, computer } = server;
  const relay = relayClient({
    self, name, development, origin, computer,
    daemonToken: "token" in server ? server.token : undefined,
    remember: peer => events.paired({ origin, computer: peer }),
    update: () => events.status(relay.state.status, !!connection),
    computers: {
      known: () => false,
      paired: () => { throw Error("Unexpected pairing request."); },
      open(link) { connection = link; },
      closed(link) {
        if (connection !== link) return;
        connection = undefined;
        for (const call of calls.values()) call.reject(Error("Connection lost. Check the chat before retrying."));
        calls.clear();
      },
      receive(link, value) {
        if (link !== connection || !value || typeof value !== "object") return;
        const packet = value as { id: number; result?: unknown; error?: string; changes?: Change[] };
        if (Array.isArray(packet.changes)) return events.changed(packet.changes);
        const call = calls.get(packet.id);
        if (!call) return;
        if (typeof packet.error === "string") call.reject(Error(packet.error));
        else call.resolve(packet.result);
      },
    },
  });
  return {
    start: relay.start,
    call<K extends keyof Actions>(op: K, params: Actions[K][0]): Promise<Actions[K][1]> {
      const link = connection;
      if (!link) return Promise.reject(Error("Reconnect to the server first."));
      const id = ++counter;
      return new Promise<Actions[K][1]>((resolve, reject) => {
        const timer = setTimeout(() => {
          calls.delete(id);
          reject(Error("No reply from the server. Check the chat before retrying."));
        }, 25_000);
        const finish = () => { clearTimeout(timer); calls.delete(id); };
        const fail = (error: Error) => { finish(); reject(error); };
        calls.set(id, { resolve: value => { finish(); resolve(value as Actions[K][1]); }, reject: fail });
        void link.send({ id, request: { op, ...params } }, () => connection === link && calls.has(id)).catch(fail);
      });
    },
  };
}

export type Daemon = ReturnType<typeof connectDaemon>;
