import { createServer } from "node:http";
import { createRequire } from "node:module";
import { once } from "node:events";

const companion = createRequire(new URL("../companion/package.json", import.meta.url));
export const roles = ["controller", "agent"];
export const localOrigin = "http://127.0.0.1:1425";
const other = role => role === "agent" ? "controller" : "agent";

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

// Only the authenticated native windows can configure the test. They still
// have to sign the relay challenge and complete Companion's ordinary handshake.
export async function startPairServer({ keys, config, folders, restart, ready, port = 1425, webviewOrigin = "http://localhost:1421" }) {
  const { WebSocketServer } = companion("next/dist/compiled/ws/index.js");
  const controls = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const owners = [];
  const relay = config.local ? (await import("../companion/server/pairing.mjs")).pairing(owners) : null;
  const server = createServer((_, response) => response.writeHead(404).end());
  const peers = new Map();
  let phase = config.auto ? "waiting" : "manual";
  let started = false, scenario = "waiting";
  let linked = false;
  const network = { latency: 0, loss: 0, bandwidth: 0, agent: false, controller: false, interrupt: false };
  function send(role, msg) {
    const socket = peers.get(role)?.socket;
    if (socket?.readyState === 1) socket.send(JSON.stringify(msg));
  }
  function broadcast(msg) {
    for (const role of roles) send(role, msg);
  }
  function publish() {
    const state = {};
    for (const role of roles) {
      const peer = peers.get(role);
      state[role] = peer?.linked ? "Connected" : network[role] ? "Disconnected"
        : peer?.ready ? "On relay" : peer ? "Starting" : "Offline";
    }
    broadcast({ type: "state", state, network, phase });
    const agent = peers.get("agent"), controller = peers.get("controller");
    // A socket can be open while a WebView is still on its startup error screen.
    if (!agent?.mounted || !controller?.mounted) return;
    if (!started) {
      started = true;
      ready("windows");
    }
    if (agent.linked && controller.linked) {
      if (!linked) {
        linked = true;
        phase = "paired";
        ready("paired");
        broadcast({ type: "state", state, network, phase });
      }
      if (config.scenario && scenario === "waiting") {
        scenario = "disconnect";
        network.agent = true;
        publish();
      } else if (scenario === "reconnect") {
        scenario = "done";
        ready("scenario");
      }
      return;
    }
    linked = false;
    if (scenario === "disconnect" && !agent.linked && !controller.linked) {
      scenario = "reconnect";
      network.agent = false;
      publish();
    }
    if (phase === "waiting" && agent.ready && controller.ready) {
      // Respect saved grants, pauses and revocations. Never regenerate an
      // invitation during a reconnect, hot reload or independent restart.
      if (agent.saved || controller.saved) {
        phase = "saved";
      } else {
        phase = "inviting";
        send("agent", { type: "invite" });
      }
    }
    if (phase === "inviting" && agent.code) {
      phase = "joining";
      send("controller", { type: "join", code: agent.code });
    }
    if (phase === "joining" && controller.match && agent.match) {
      if (controller.match !== agent.match) {
        phase = "mismatch";
        publish();
      } else {
        phase = "approving";
        send("agent", { type: "approve", match: agent.match });
      }
    }
  }
  controls.on("connection", (socket, role) => {
    socket.on("error", () => socket.terminate());
    const peer = { socket };
    socket.on("close", () => {
      if (peers.get(role) !== peer) return;
      peers.delete(role);
      started = false;
      linked = false;
      owners.splice(0, owners.length, ...Array.from(peers.values(), p => p.id));
      publish();
    });
    socket.on("message", (raw, binary) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return socket.close(1007); }
      if (binary || !msg || typeof msg.type !== "string") return socket.close(1008);
      if (!peer.id) {
        if (msg.type !== "hello" || !/^[a-f0-9]{64}$/.test(msg.id) || !/^B[A-Za-z0-9+/]{86}=$/.test(msg.key)) return socket.close(1008);
        const opposite = peers.get(other(role));
        if (opposite && (msg.id === opposite.id || msg.key === opposite.key)) return socket.close(4409);
        peers.get(role)?.socket.close();
        Object.assign(peer, { id: msg.id, key: msg.key });
        peers.set(role, peer);
        owners.splice(0, owners.length, ...Array.from(peers.values(), p => p.id));
        send(role, { type: "start", ...config, ...folders[role] });
        if (opposite) {
          send(role, { type: "peer", key: opposite.key });
          send(other(role), { type: "peer", key: msg.key });
        }
        publish();
        return;
      }
      if (peers.get(role) !== peer) return;
      switch (msg.type) {
        case "status":
          Object.assign(peer, {
            mounted: msg.mounted === true, ready: msg.ready === true,
            linked: msg.linked === true, saved: msg.saved === true,
            code: /^\d{9}$/.test(msg.code) ? msg.code : "",
            match: /^[a-f0-9]{8}$/.test(msg.match) ? msg.match : "",
          });
          break;
        case "network":
          for (const [key, max] of [["latency", 5000], ["loss", 100], ["bandwidth", 10240]]) {
            if (Number.isInteger(msg[key]) && msg[key] >= 0 && msg[key] <= max) network[key] = msg[key];
          }
          break;
        case "offline":
          if (roles.includes(msg.role) && typeof msg.value === "boolean") network[msg.role] = msg.value;
          break;
        case "interrupt":
          network.interrupt = msg.value === true;
          break;
        case "restart":
          if (roles.includes(msg.role)) restart(msg.role);
          return;
        case "pair":
          if (config.local && roles.every(r => peers.get(r)?.ready && !peers.get(r).saved)) phase = "waiting";
          break;
        case "log":
          if (/^[a-zA-Z ]{1,40}$/.test(msg.label)) {
            broadcast({ type: "log", role, label: msg.label, dropped: msg.dropped === true });
          }
          return;
        default: return;
      }
      publish();
    });
  });
  server.on("upgrade", (request, socket, head) => {
    const protocol = request.headers["sec-websocket-protocol"];
    const role = roles.find(r => keys[r] && protocol === "pair-" + keys[r]);
    const hub = request.url === "/dev-pair" ? controls : request.url === "/api/v3/relay" ? relay : null;
    if (!role || !hub || request.headers.origin !== webviewOrigin) return socket.destroy();
    hub.handleUpgrade(request, socket, head, ws => hub.emit("connection", ws, hub === controls ? role : request));
  });
  server.listen(port, "127.0.0.1");
  try {
    await once(server, "listening");
  } catch (error) {
    controls.close();
    relay?.close();
    throw error;
  }
  return {
    port: server.address().port,
    close() {
      for (const hub of [relay, controls]) {
        if (!hub) continue;
        for (const client of hub.clients) client.terminate();
        hub.close();
      }
      server.close();
    },
  };
}
