import { identity, type relayClient, type TestTransport } from "../../../companion/src/lib/relay";
import type { DevPairLaunch } from "../../../types/git";
import { exchange, joinComputer, joining, useComputers } from "./stores/remote-computers";

type Role = DevPairLaunch["role"];
type Config = { local: boolean; origin: string; auto: boolean; project: string; inbox: string };
type Network = Record<Role, boolean> & { latency: number; loss: number; bandwidth: number; interrupt: boolean };
type Entry = { role: Role; label: string; dropped: boolean };
type Snapshot = { phase: string; state: Record<Role, string>; network: Network; log: Entry[]; error?: string };
type Relay = ReturnType<typeof relayClient>;
type Message =
  | ({ type: "start" } & Config)
  | { type: "peer"; key: string }
  | ({ type: "state" } & Omit<Snapshot, "log" | "error">)
  | ({ type: "log" } & Entry)
  | { type: "invite" }
  | { type: "join"; code: string }
  | { type: "approve"; match: string };

export type DevPair = Awaited<ReturnType<typeof startPair>>;

const labels = {
  offer: "Submit", ready: "Ready", receipt: "Receipt", chunk: "File block", finish: "Finish",
  delta: "Text delta", decisions: "Approval request", decision: "Approval reply", response: "Response",
  denied: "Denied", cancel: "Cancel", progress: "Progress", resume: "Resume", readiness: "Readiness",
  capabilities: "Capabilities", catalog: "Models", fetchChanges: "Request changes", workspace: "Workspace",
};
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? value as Record<string, unknown> : {};

// Never copy free-form packet fields to the control socket.
export function describePacket(value: unknown) {
  const packet = object(value);
  const kind = typeof packet.kind === "string" ? packet.kind : "";
  let label = Object.hasOwn(labels, kind) ? labels[kind as keyof typeof labels] : "Message";
  const body = object(packet.body);
  const block = kind === "chunk" || kind === "workspace" &&
    (object(body.action).op === "write" || typeof object(body.value).data === "string");
  if (kind === "workspace" && block) label = "Workspace block";
  if (kind === "offer") label = packet.prompt ? "Submit prompt" : "Offer files";
  return { label, block };
}

export async function startPair({ role, key }: DevPairLaunch) {
  const self = await identity("desktop");
  const protocol = "pair-" + key;
  const url = "ws://127.0.0.1:1425";
  const control = new WebSocket(url + "/dev-pair", protocol);
  const listeners = new Set<() => void>(), clients = new Set<() => void>();
  let peerKey = "", relay: Relay | undefined, previous = "", mounted = false;
  let snapshot: Snapshot = {
    phase: "waiting", state: { agent: "Starting", controller: "Starting" }, log: [],
    network: { agent: false, controller: false, latency: 0, loss: 0, bandwidth: 0, interrupt: false },
  };
  function change(next: Partial<Snapshot>) {
    snapshot = { ...snapshot, ...next };
    listeners.forEach(fn => fn());
  }
  function send(message: object) {
    if (control.readyState === WebSocket.OPEN) control.send(JSON.stringify(message));
  }
  function status() {
    const state = relay?.state;
    const device = exchange.devices.find(d => d.key === peerKey);
    const next = JSON.stringify({
      type: "status", mounted, ready: !!state?.ready, saved: exchange.devices.length > 0,
      linked: !!device && exchange.links.has(device.id),
      code: state?.computerInvite ? state.offer?.code : undefined,
      match: role === "agent" && state?.computerInvite ? state.match : joining?.relay.state.match,
    });
    if (next === previous || control.readyState !== WebSocket.OPEN) return;
    previous = next;
    control.send(next);
  }
  const config = await new Promise<Config>((resolve, reject) => {
    const timer = setTimeout(() => { control.close(); reject(Error("Run Dev Pair did not respond.")); }, 10000);
    control.onopen = () => send({ type: "hello", id: self.id, key: self.key });
    control.onclose = event => {
      clearTimeout(timer);
      const error = event.code === 4409 ? "Both windows share an identity. Check WebView storage." : "Pair launcher unavailable. Restart Run Dev Pair.";
      reject(Error(error));
      change({ error });
    };
    control.onmessage = event => {
      try {
        const message: Message = JSON.parse(event.data);
        switch (message.type) {
          case "start":
            clearTimeout(timer);
            resolve(message);
            break;
          case "peer":
            peerKey = message.key;
            status();
            break;
          case "state": {
            const offline = snapshot.network[role];
            change({ phase: message.phase, state: message.state, network: message.network });
            if (offline !== message.network[role]) [...clients].forEach(dial => dial());
            break;
          }
          case "log":
            change({ log: [message, ...snapshot.log.slice(0, 39)] });
            break;
          case "invite":
            if (role === "agent" && peerKey && !exchange.devices.length) relay?.invite(true);
            break;
          case "join":
            if (role === "controller" && peerKey && !exchange.devices.length) joinComputer(message.code);
            break;
          case "approve":
            if (role === "agent" && peerKey && relay?.state.computerInvite && relay.state.match === message.match) {
              relay.approve(message.match, true);
            }
            break;
        }
      } catch (error) { change({ error: String(error) }); }
    };
  });

  const transport: TestTransport = {
    loopback: config.local ? () => new WebSocket(url + "/api/v3/relay", protocol) : undefined,
    offline: () => snapshot.network[role],
    listen(dial) {
      clients.add(dial);
      return () => clients.delete(dial);
    },
    async beforeSend(value) {
      const { label, block } = describePacket(value);
      const { loss, bandwidth, latency, interrupt } = snapshot.network;
      if (interrupt && block) {
        send({ type: "interrupt", value: false });
        send({ type: "log", label: "Interrupted transfer", dropped: true });
        return "interrupt";
      }
      const bytes = bandwidth ? new TextEncoder().encode(JSON.stringify(value)).length : 0;
      const delay = latency + (bandwidth ? bytes * 1000 / (1024 * bandwidth) : 0);
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      const dropped = Math.random() * 100 < loss;
      send({ type: "log", label, dropped });
      return dropped ? "drop" : "send";
    },
  };
  return {
    ...config, self, role, transport, send, status,
    label: role === "controller" ? "Dev Controller" : "Dev Agent",
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    snapshot: () => snapshot,
    attach(current?: Relay) {
      mounted = true;
      relay = current;
      const unsubscribe = useComputers.subscribe(status);
      status();
      return () => { relay = undefined; unsubscribe(); };
    },
    enableWorkspace() {
      const d = exchange.devices.find(device => device.key === peerKey);
      if (!config.local || !d || !exchange.links.has(d.id)) throw Error("Connect both local desktops first.");
      if (d.inbox && d.inbox !== config.inbox || d.project && d.project !== config.project || d.remoteUrl || d.githubOwners) {
        throw Error("This computer already uses different folders. Review its permissions in Connect.");
      }
      exchange.update(d, {
        rules: { ...d.rules, sendFiles: "allow", receiveFiles: "allow" }, inbox: config.inbox,
        ...(!d.owner ? { project: config.project, sync: true } : {}),
        workspaceView: true, workspaceFiles: true, workspaceHandoff: true,
      });
    },
  };
}
