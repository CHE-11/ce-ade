// Pairs the two test desktops with the requests that their Connect panels make.
import { control, until } from "./connect-fixture.mjs";

export const roles = ["controller", "agent"];
export const localOrigin = "http://127.0.0.1:1425";

export function options(args, hostedOrigin) {
  if (args.some(arg => !["--hosted", "--manual", "--scenario"].includes(arg))) {
    throw Error("Use --hosted, --manual or --scenario.");
  }
  const local = !args.includes("--hosted");
  const auto = local && !args.includes("--manual");
  const scenario = args.includes("--scenario");
  if (scenario && !auto) throw Error("The reconnect scenario requires automatic local pairing.");
  const origin = local ? localOrigin : hostedOrigin?.trim().replace(/\/$/, "") || "";
  if (!local && origin && (!origin.startsWith("https://") || new URL(origin).origin !== origin)) {
    throw Error("CE_ADE_PAIR_ORIGIN must be a dedicated HTTPS origin.");
  }
  return { local, auto, origin, scenario };
}

/** The daemon of one desktop. Its window may replace it, so every request can connect again. */
export function daemonOf(home) {
  let connection;
  return {
    async request(request) {
      connection ??= control(home);
      const current = connection;
      try {
        return await (await current).request(request);
      } catch (error) {
        if (connection === current) connection = undefined;
        void current.then(({ close }) => close(), () => {});
        throw error;
      }
    },
    /** The next request connects again, for example to the daemon of a new build. */
    close() {
      void connection?.then(({ close }) => close(), () => {});
      connection = undefined;
    },
  };
}

const state = desktop => desktop.request({ action: "state" });
const other = role => role === "agent" ? "controller" : "agent";

/** Enters the relay on both sides and shares the test project. Without `auto` a person pairs them. */
export async function pairDesktops(desktops, { origin, local, auto, project, allow }) {
  const { controller, agent } = desktops;
  if (local) allow((await state(agent)).id);
  const relay = { ...(origin && { relay: origin }), ...(local && { companion: "http://127.0.0.1:3000" }) };
  // Both run on one computer, whose name would otherwise stand for the two of them.
  await controller.request({ action: "configure", name: "Dev Controller", ...relay });
  await agent.request({ action: "configure", name: "Dev Agent", ...relay, projects: [project], ...(origin && { hosting: true }) });
  if (!auto) return "manual";
  await until(async () => {
    const { status, error } = await state(agent);
    if (status === "failed" || status === "unregistered") throw Error(error || "The local relay refused the Agent.");
    return status === "online";
  }, 20_000);
  const known = await Promise.all(roles.map(async role => (await state(desktops[role])).devices.some(device => device.role === other(role))));
  if (known.every(Boolean)) return "saved";
  await agent.request({ action: "pair", access: "edit" });
  const { link } = await until(async () => (await state(agent)).invite);
  await controller.request({ action: "join", code: link });
  await until(async () => {
    const { joining } = await state(controller);
    if (joining?.closed && !joining.device) throw Error(joining.status);
    return joining?.device;
  });
  return "paired";
}

/** Works on the Agent from the Controller, cuts both off the relay and expects both to return. */
export async function checkReconnect({ controller, agent }, drop) {
  const device = (await state(controller)).devices.find(device => device.role === "agent").id;
  const { channel } = await controller.request({ action: "open", device });
  let seen, id = 0;
  const packets = [];
  async function follow(ready, wait = 30_000) {
    const end = Date.now() + wait;
    while (Date.now() < end) {
      const next = await controller.request({ action: "receive", channel, seen });
      seen = next.revision;
      packets.push(...next.packets);
      if (next.closed) throw Error(next.status);
      if (ready(next)) return next;
    }
    throw Error("The Controller did not reach the Agent.");
  }
  async function list() {
    const request = ++id;
    await controller.request({ action: "send", channel, packet: { id: request, request: { op: "list" } } });
    await follow(() => packets.some(packet => packet.id === request));
    return packets.find(packet => packet.id === request).result;
  }
  const first = await follow(next => next.connected);
  const before = await list();
  drop();
  await follow(next => next.connected && next.connection !== first.connection);
  await until(async () => (await state(agent)).status === "online");
  const after = await list();
  await controller.request({ action: "close", channel });
  if (!before?.projects.length || after?.projects[0] !== before.projects[0]) throw Error("The Agent's project was lost while reconnecting.");
}
