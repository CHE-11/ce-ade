import {
  startRegistration,
  startAuthentication,
} from "@simplewebauthn/browser";
export const choices = {
  once: "Allow once",
  deny: "Deny once",
  alwaysProject: "Always allow in project",
  alwaysAny: "Always allow in all projects",
  never: "Never allow in project",
};
export type Decision = keyof typeof choices;
export type Question = {
  id: string;
  title: string;
  options: string[];
  multiple: boolean;
  custom: boolean;
};
export type RequestCard = {
  revision?: string;
  restricted?: boolean;
  id: string;
  expires?: number;
  command: string;
  reason: string;
  paths: string[];
  decisions: Decision[];
  questions?: Question[];
  cancel?: boolean;
};
export type FileChange = {
  restricted?: boolean;
  unrelated?: boolean;
  path: string;
  revision: string;
  status: string;
  patch: string;
  notice?: string;
};
export type Chat = {
  historyCursor?: string;
  id: string;
  project: string;
  agent: string;
  title: string;
  turn: string;
  status:
    | "Running"
    | "Waiting"
    | "Completed"
    | "Failed"
    | "Cancelled"
    | "Idle"
    | "Editing";
  activity: string;
  started: number;
  updated: number;
  messages: { id?: string; role: string; text: string }[];
  requests: RequestCard[];
  files: FileChange[];
  plan?: string;
};
export type Snapshot = {
  epoch?: string;
  capabilities?: {
    actionVerification?: boolean;
    history?: boolean;
    historyPages?: boolean;
  };
  version: 1;
  desktop: string;
  name: string;
  sequence: number;
  projects: { id: string; name: string }[];
  agents: {
    id: string;
    models: string[];
    modes: string[];
    steer: boolean;
    cancel: boolean;
  }[];
  chats: Chat[];
  pushKey?: string;
};
export function reconcile(prev: Snapshot | undefined, next: Snapshot) {
  if (
    next.version !== 1 ||
    !next.desktop ||
    !Array.isArray(next.chats) ||
    (prev && prev.desktop !== next.desktop)
  )
    throw Error("Incompatible desktop. Reload to reconnect.");
  if (prev && prev.epoch !== next.epoch)
    throw new Locked("Desktop restarted. Sign in again.");
  if (prev && prev.sequence >= next.sequence) return prev;
  const allowed = new Set(next.projects.map((p) => p.id));
  const chats = next.chats
    .filter((c) => allowed.has(c.project))
    .map((c) => {
      if (
        !c.requests.some((r) => r.restricted) &&
        !c.files.some((f) => f.restricted)
      )
        return c;
      return {
        ...c,
        title: "Restricted conversation",
        historyCursor: undefined,
        activity: "Review on the desktop",
        messages: [],
        files: [],
        requests: [],
        plan: undefined,
      };
    });
  return { ...next, chats };
}
export function origin(input: string) {
  const u = new URL(input);
  if (
    u.protocol !== "https:" ||
    !u.hostname.endsWith(".ts.net") ||
    u.username ||
    u.password ||
    u.port ||
    u.href !== u.origin + "/"
  )
    throw Error("Enter a private https://…ts.net address.");
  return u.origin;
}
export class Locked extends Error {}
export class Rejected extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function prepareCommand(
  path: string,
  body: object,
  key = crypto.randomUUID() as string,
) {
  return Object.freeze({ path, payload: JSON.stringify(body), key });
}
export async function sendCommand(
  ticket: ReturnType<typeof prepareCommand>,
  verify = false,
) {
  const { path, payload, key } = ticket;
  const data = JSON.parse(payload);
  if (verify) {
    const options = await api<
      Parameters<typeof startAuthentication>[0]["optionsJSON"]
    >("auth/action/options", { path, body: data, key });
    data.proof = await startAuthentication({
      optionsJSON: { ...options, userVerification: "required" },
    });
  }
  return api<{ id: string }>(path, data, key);
}
export async function api<T>(
  path: string,
  body?: unknown,
  key?: string,
): Promise<T> {
  const res = await fetch("/api/v1/" + path, {
    cache: "no-store",
    redirect: "error",
    credentials: "same-origin",
    signal: AbortSignal.timeout(15000),
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": key ?? crypto.randomUUID(),
          },
          body: JSON.stringify(body),
        }),
  });
  if (res.status === 401) throw new Locked("Sign in with your security key.");
  if (!res.ok)
    throw new Rejected(
      res.status,
      res.status === 409
        ? "Already handled or out of date. Refresh the chat."
        : "Desktop request failed (" +
            res.status +
            "). Check the desktop and VPN.",
    );
  return res.status === 204 ? (undefined as T) : res.json();
}
export async function authenticate(register: boolean) {
  if (!window.isSecureContext || !window.PublicKeyCredential)
    throw Error("WebAuthn requires a supported browser and HTTPS.");
  const base = "auth/" + (register ? "register" : "login");
  const response = register
    ? await startRegistration({
        optionsJSON: {
          ...(await api<Parameters<typeof startRegistration>[0]["optionsJSON"]>(
            base + "/options",
            {
              code: window
                .prompt("Enter the one-time enrollment code shown in CE-ADE.")
                ?.trim(),
            },
          )),
          attestation: "direct",
          authenticatorSelection: {
            authenticatorAttachment: "cross-platform",
            userVerification: "required",
          },
        },
      })
    : await startAuthentication({
        optionsJSON: {
          ...(await api<
            Parameters<typeof startAuthentication>[0]["optionsJSON"]
          >(base + "/options", {})),
          userVerification: "required",
        },
      });
  return api(base + "/verify", response);
}
export function watch(
  receive: (s: Snapshot) => void,
  error: (e: unknown) => void,
) {
  let closed = false,
    serial = 0,
    stream: EventSource | undefined,
    retry: ReturnType<typeof setTimeout> | undefined,
    delay = 1000,
    current: Snapshot | undefined;
  async function refresh() {
    const id = ++serial;
    stream?.close();
    clearTimeout(retry);
    function fail(e: unknown) {
      if (closed || id !== serial) return;
      stream?.close();
      error(e);
      if (!(e instanceof Locked)) {
        retry = setTimeout(refresh, delay);
        delay = Math.min(delay * 2, 30000);
      }
    }
    try {
      const data = await api<Snapshot>("snapshot");
      if (closed || id !== serial) return;
      current = reconcile(current, data);
      receive(current);
      stream = new EventSource("/api/v1/events?after=" + current.sequence);
      stream.onmessage = (e) => {
        if (closed || id !== serial) return;
        try {
          current = reconcile(current, JSON.parse(e.data));
          receive(current);
          delay = 1000;
        } catch (err) {
          fail(err);
        }
      };
      stream.onerror = () => fail(Error("Disconnected. Reconnecting…"));
    } catch (e) {
      fail(e);
    }
  }
  const resume = () => {
    if (!document.hidden) void refresh();
  };
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  void refresh();
  return () => {
    closed = true;
    stream?.close();
    clearTimeout(retry);
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("online", resume);
  };
}
