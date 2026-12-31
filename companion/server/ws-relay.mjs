import ws from "next/dist/compiled/ws/index.js";
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";

export const MAX_OUTER_FRAME = 512_000;
const MAX_PAYLOAD_CHARS = 384_000;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const MAX_CLIENTS_PER_HOST = 64;
const MAX_TOTAL_SOCKETS = 1024;
const MAX_FRAMES_PER_SECOND = 4000;
const UNREGISTERED_MAX_BYTES = 4096;

// RFC 8410 SubjectPublicKeyInfo prefix for a 32-byte raw Ed25519 public key.
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const B64U_32 = /^[\w-]{43}$/;
const B64U_64 = /^[\w-]{86}$/;
const HEX_64 = /^[a-f0-9]{64}$/;
const B64U_PAYLOAD = /^[\w-]+$/;

function decodeFixedB64u(value, expectedBytes, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) return null;
  const buf = Buffer.from(value, "base64url");
  return buf.length === expectedBytes ? buf : null;
}

function verifyEd25519(rawPublicKey32, messageUtf8, signature64) {
  const key = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, rawPublicKey32]),
    format: "der",
    type: "spki",
  });
  return verify(null, Buffer.from(messageUtf8, "utf8"), key, signature64);
}

// Only registered host daemons can submit encrypted Web Push records. Never follow
// redirects or let a subscription turn the relay into a general HTTP proxy.
export async function forwardPush({ endpoint, authorization, body }) {
  if (
    typeof endpoint !== "string" ||
    endpoint.length > 4096 ||
    typeof authorization !== "string" ||
    !/^vapid t=[\w.-]{1,1500}, k=B[\w-]{86}$/.test(authorization) ||
    typeof body !== "string" ||
    !/^[\w-]{1,1024}$/.test(body)
  ) {
    return;
  }
  const url = new URL(endpoint);
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    (!["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"].includes(url.hostname) &&
      !/^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname))
  ) {
    return;
  }
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: {
      authorization,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "300",
    },
    body: Buffer.from(body, "base64url"),
  });
  await response.body?.cancel();
  return response.status;
}

export function wsRelay(options = {}) {
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const authTimeoutMs = options.authTimeoutMs ?? 10_000;
  const hub = new ws.WebSocketServer({
    noServer: true,
    maxPayload: MAX_OUTER_FRAME,
    perMessageDeflate: false,
  });
  const hosts = new Map();

  function send(socket, frame) {
    if (socket.readyState !== 1) return false;
    if (socket.bufferedAmount > MAX_BUFFER_BYTES) {
      socket.terminate();
      return false;
    }
    socket.send(JSON.stringify(frame));
    return true;
  }

  function cleanup(socket) {
    if (socket.ended) return;
    socket.ended = true;
    if (socket.hostId && hosts.get(socket.hostId) === socket) {
      hosts.delete(socket.hostId);
      for (const client of socket.clients.values()) {
        client.host = null;
        if (client.readyState === 1) client.close(4000, "Host disconnected");
      }
      socket.clients.clear();
    }
    if (socket.host) {
      const host = socket.host;
      socket.host = null;
      if (host.clients.delete(socket.sid)) {
        send(host, { type: "client_close", channelId: socket.sid });
      }
    }
  }

  const pulse = setInterval(() => {
    const now = Date.now();
    for (const socket of hub.clients) {
      if (!socket.hostId && !socket.host && now - socket.created > authTimeoutMs) {
        socket.terminate();
        continue;
      }
      if (!socket.alive) {
        socket.terminate();
        continue;
      }
      socket.alive = false;
      socket.ping();
      send(socket, { type: "heartbeat" });
    }
  }, heartbeatMs);
  pulse.unref?.();

  hub.on("close", () => clearInterval(pulse));

  hub.on("connection", (socket) => {
    if (hub.clients.size > MAX_TOTAL_SOCKETS) {
      socket.terminate();
      return;
    }
    socket.alive = true;
    socket.created = Date.now();
    socket.sid = randomUUID();
    socket.nonce = randomBytes(32).toString("hex");
    socket.on("pong", () => {
      socket.alive = true;
    });
    socket.on("close", () => cleanup(socket));
    socket.on("error", () => socket.terminate());

    send(socket, { type: "challenge", sid: socket.sid, nonce: socket.nonce });

    let pushes = 0;
    let budget = MAX_FRAMES_PER_SECOND;
    let windowStart = Date.now();

    socket.on("message", (raw, binary) => {
      if (socket.readyState !== 1) return;
      socket.alive = true;
      const now = Date.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        budget = MAX_FRAMES_PER_SECOND;
      }
      if (binary || --budget < 0) {
        socket.close(1008, "Rate or framing limit exceeded");
        return;
      }
      if (!socket.hostId && !socket.host && raw.length > UNREGISTERED_MAX_BYTES) {
        socket.close(1008, "Handshake frame too large");
        return;
      }

      let frame;
      try {
        frame = JSON.parse(raw.toString("utf8"));
      } catch {
        socket.close(1007, "Invalid JSON");
        return;
      }
      if (!frame || typeof frame !== "object") {
        socket.close(1008, "Invalid frame");
        return;
      }

      if (frame.type === "ping") {
        send(socket, { type: "pong", ts: typeof frame.ts === "number" ? frame.ts : now });
        return;
      }

      try {
        // Initial role registration: either a host daemon or a client reaching a hostId.
        if (!socket.hostId && !socket.host) {
          if (frame.type === "register_host") {
            const edRaw = decodeFixedB64u(frame.ed25519Pk, 32, B64U_32);
            const xRaw = decodeFixedB64u(frame.x25519Pk, 32, B64U_32);
            const sigRaw = decodeFixedB64u(frame.signature, 64, B64U_64);
            if (!edRaw || !xRaw || !sigRaw) {
              socket.close(4401, "Invalid host credentials");
              return;
            }
            const transcript = `ce-ade-relay-host/1:${socket.sid}:${socket.nonce}:${frame.x25519Pk}`;
            if (!verifyEd25519(edRaw, transcript, sigRaw)) {
              socket.close(4401, "Host signature verification failed");
              return;
            }
            const hostId = createHash("sha256").update(edRaw).digest("hex");
            const previous = hosts.get(hostId);
            if (previous && previous !== socket) {
              hosts.delete(hostId);
              for (const client of previous.clients.values()) {
                client.host = null;
                if (client.readyState === 1) client.close(4000, "Host reconnected");
              }
              previous.clients.clear();
              previous.ended = true;
              if (previous.readyState === 1) previous.close(4409, "Replaced by newer host session");
            }
            socket.hostId = hostId;
            socket.ed25519Pk = frame.ed25519Pk;
            socket.x25519Pk = frame.x25519Pk;
            socket.clients = new Map();
            hosts.set(hostId, socket);
            send(socket, { type: "host_registered", hostId, sid: socket.sid });
            return;
          }

          if (frame.type === "connect_host") {
            const { hostId, clientEphPk } = frame;
            if (typeof hostId !== "string" || !HEX_64.test(hostId) || !decodeFixedB64u(clientEphPk, 32, B64U_32)) {
              socket.close(4401, "Invalid client handshake");
              return;
            }
            const host = hosts.get(hostId);
            if (!host || host.readyState !== 1 || host.clients.size >= MAX_CLIENTS_PER_HOST) {
              socket.close(4004, "Host offline");
              return;
            }
            socket.host = host;
            host.clients.set(socket.sid, socket);
            send(host, {
              type: "client_open",
              channelId: socket.sid,
              clientEphPk,
            });
            send(socket, {
              type: "host_info",
              channelId: socket.sid,
              hostId,
              hostEd25519Pk: host.ed25519Pk,
              hostX25519Pk: host.x25519Pk,
            });
            return;
          }

          socket.close(4401, "Expected register_host or connect_host");
          return;
        }

        // Registered host daemon actions
        if (socket.hostId) {
          if (frame.type === "push") {
            if (pushes >= 24) return;
            pushes++;
            void forwardPush(frame)
              .then((status) => {
                if (!status || status >= 300) send(socket, { type: "push_error", status });
              })
              .catch(() => send(socket, { type: "push_error" }))
              .finally(() => {
                pushes--;
              });
            return;
          }

          if (frame.type === "drop_client") {
            const target = typeof frame.channelId === "string" ? socket.clients.get(frame.channelId) : null;
            if (target) {
              socket.clients.delete(target.sid);
              target.host = null;
              const code = Number.isInteger(frame.code) && frame.code >= 4000 && frame.code <= 4999 ? frame.code : 4403;
              if (target.readyState === 1) target.close(code, "Closed by host");
            }
            return;
          }

          if (frame.type === "frame") {
            const lane = frame.lane === "bulk" ? "bulk" : frame.lane === "ctrl" ? "ctrl" : null;
            const payload = frame.payload;
            if (
              !lane ||
              typeof frame.channelId !== "string" ||
              typeof payload !== "string" ||
              payload.length === 0 ||
              payload.length > MAX_PAYLOAD_CHARS ||
              !B64U_PAYLOAD.test(payload)
            ) {
              socket.close(1008, "Invalid host frame");
              return;
            }
            const target = socket.clients.get(frame.channelId);
            if (!target) return;
            // Isolate wedged clients so one slow consumer never disconnects the host daemon.
            if (!send(target, { type: "frame", lane, payload })) {
              socket.clients.delete(target.sid);
              target.host = null;
              send(socket, { type: "client_close", channelId: target.sid });
            }
            return;
          }

          socket.close(1008, "Unknown host message");
          return;
        }

        // Connected client actions
        if (socket.host) {
          if (frame.type !== "frame") {
            socket.close(1008, "Unknown client message");
            return;
          }
          const lane = frame.lane === "bulk" ? "bulk" : frame.lane === "ctrl" ? "ctrl" : null;
          const payload = frame.payload;
          if (
            !lane ||
            typeof payload !== "string" ||
            payload.length === 0 ||
            payload.length > MAX_PAYLOAD_CHARS ||
            !B64U_PAYLOAD.test(payload)
          ) {
            socket.close(1008, "Invalid client frame");
            return;
          }
          const host = socket.host;
          if (!host || host.readyState !== 1) {
            socket.close(4000, "Host disconnected");
            return;
          }
          send(host, {
            type: "frame",
            channelId: socket.sid,
            lane,
            payload,
          });
        }
      } catch {
        socket.close(4401, "Relay error");
      }
    });
  });

  return hub;
}
