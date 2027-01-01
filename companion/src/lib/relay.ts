// A phone's side of the relay. `desktop/src-tauri/src/connect` is the computer's side of the same protocol,
// and `relay/pairing.mjs` passes the encrypted frames between them.
import { answer, createSigner, digest, trafficKeys, validateSigner, type Offer, type Signer } from "./hybrid";

const maxFrame = 2_100_000;
// Shared with the desktop TypeScript build, where Node globals are intentionally absent.
declare const process: { env: { NEXT_PUBLIC_RELAY_ORIGIN?: string; NODE_ENV?: string } };
// Supplied by the trusted static build. Neither a link nor the relay controls this value.
export function trustedRelay(configured = process.env.NEXT_PUBLIC_RELAY_ORIGIN, mode = process.env.NODE_ENV) {
  const development = mode === "development";
  const raw = configured || (development ? "http://127.0.0.1:3001" : "");
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.origin === raw && (url.protocol === "https:" || (development && url.protocol === "http:" && url.hostname === "127.0.0.1"))) {
      return raw;
    }
  } catch { /* Reject an invalid build variable. */ }
  return "";
}
export const relayOrigin = trustedRelay();

export type Identity = { key: string; box: CryptoKey; signer: Signer };
/** A paired computer. The keys pin it, so the relay cannot answer in its place. */
export type Computer = { origin: string; owner: string; key: string; name: string };
export type Invitation = { code: string } | { computer: Computer; token: string };
export type LinkEvents = { status: (text: string, connected: boolean) => void; packet: (value: unknown) => void };
/** Carries packets to one computer. A desktop has its own daemon for this; see `daemonLink`. */
export type Link = { start: (events: LinkEvents) => () => void; send: (packet: unknown) => Promise<void> };
/** Only tests use a relay on the same computer. */
export type Development = { socket: (origin: string) => WebSocket };

const utf = new TextEncoder();
const decode = (text: string) => Uint8Array.from(atob(text), c => c.charCodeAt(0));
function encode(buffer: ArrayBuffer | Uint8Array<ArrayBuffer>) {
  const bytes = new Uint8Array(buffer);
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
const hex = (bytes: Uint8Array) => Array.from(bytes, x => x.toString(16).padStart(2, "0")).join("");

/** Enforce the same key policy for an IndexedDB restore as for a new phone. */
export async function phoneIdentity(pair: CryptoKeyPair, stored?: Signer): Promise<Identity> {
  const valid = (key: CryptoKey, type: KeyType) => key instanceof CryptoKey && key.type === type &&
    key.algorithm.name === "ECDH" && (key.algorithm as EcKeyAlgorithm).namedCurve === "P-256";
  if (!valid(pair?.privateKey, "private") || pair.privateKey.extractable || !pair.privateKey.usages.includes("deriveBits") ||
      !valid(pair?.publicKey, "public")) {
    throw Error("This browser cannot use the saved device key. Clear Companion site data and pair again.");
  }
  const signer = stored ?? await createSigner();
  validateSigner(signer);
  return { key: encode(await crypto.subtle.exportKey("raw", pair.publicKey)), box: pair.privateKey, signer };
}

export async function identity(): Promise<Identity> {
  type Stored = { box: CryptoKeyPair; signer: Signer };
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("companion-relay-v5", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  const read = () => new Promise<Stored | undefined>((resolve, reject) => {
    const work = db.transaction("keys", "readonly"), request = work.objectStore("keys").get("phone");
    work.onabort = () => reject(work.error);
    work.oncomplete = () => resolve(request.result);
  });
  try {
    let keys = await read();
    if (!keys) {
      const candidate: Stored = {
        box: await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
        signer: await createSigner(),
      };
      keys = await new Promise<Stored>((resolve, reject) => {
        const work = db.transaction("keys", "readwrite"), store = work.objectStore("keys"), request = store.get("phone");
        request.onsuccess = () => { if (!request.result) store.add(candidate, "phone"); };
        work.onabort = () => reject(work.error);
        work.oncomplete = () => resolve(request.result ?? candidate);
      }).catch(async error => {
        // Another tab may have stored the phone identity first while we generated keys.
        const winner = await read();
        if (winner) return winner;
        throw error;
      });
    }
    validateSigner(keys.signer);
    return await phoneIdentity(keys.box, keys.signer);
  } finally {
    db.close();
  }
}

/** Reads what someone scanned, pasted or typed: a link from a computer, or its nine digits. */
export function invitation(text: string, site?: string, relay = relayOrigin): Invitation | undefined {
  const digits = text.replace(/[\s-]/g, "");
  if (/^\d{9}$/.test(digits)) return { code: digits };
  try {
    const url = new URL(text.trim());
    const host = /^#v5=([\w-]{172})$/.exec(url.hash)?.[1];
    if (!host || !site || !relay || url.origin !== site || url.origin === relay ||
        url.pathname !== "/" || url.username || url.password || url.search) return;
    const bytes = decode(host.replaceAll("-", "+").replaceAll("_", "/"));
    const token = encode(bytes.slice(97)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    return { computer: { origin: relay, owner: hex(bytes.subarray(0, 32)), key: encode(bytes.slice(32, 97)), name: "Computer" }, token };
  } catch { /* Not an invitation. */ }
}

export function validComputer(value: Computer) {
  return !!relayOrigin && value?.origin === relayOrigin && /^[a-f0-9]{64}$/.test(value.owner) && /^B[A-Za-z0-9+/]{86}=$/.test(value.key)
    && typeof value.name === "string";
}

type State = { status: string; match?: string; connected: boolean; closed: boolean };
const validSid = (id: string) => typeof id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);

type Peer = { transcript?: string; sid: string; key: string; owner: string; keys: Awaited<ReturnType<typeof trafficKeys>>; nonce: string; received: number; sent: number };
type Frame = { type: string; sid: string; key: string; owner: string; from: string; to: string; body: string };
type Data = Partial<Offer> & { reveal?: string; computer?: number; name?: string; kind?: string; version?: number; value?: unknown } | null;

function connect(options: {
  self: Identity; name: string; origin: string; target: Invitation | { computer: Computer };
  changed: (state: State) => void; opened: (computer: Computer) => void; packet: (value: unknown) => void;
}, development?: Development) {
  const { self, origin, target } = options;
  const code = "code" in target ? target.code : undefined;
  const pinned = "computer" in target ? target.computer : undefined;
  const token = "token" in target ? target.token : undefined;
  const pairing = !!code || !!token;
  if (!development && (!origin || origin !== relayOrigin || origin === location.origin || (pinned && pinned.origin !== origin))) {
    throw Error("Use the configured relay on a separate origin.");
  }
  let socket: WebSocket | undefined, peer: Peer | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined, watch: ReturnType<typeof setTimeout> | undefined;
  let sid = "", commit = "", attempt = 0, connected = false, stopped = false;
  let outbound = Promise.resolve();

  function report(status: string, match?: string) {
    options.changed({ status, match, connected, closed: stopped });
  }
  function send(frame: object) {
    const text = JSON.stringify(frame);
    if (socket?.readyState !== 1 || socket.bufferedAmount > 2 * maxFrame || text.length > maxFrame) throw Error("Connection busy or message too large.");
    socket.send(text);
  }
  // One at a time, because the other side rejects a number that arrives out of order.
  function seal(type: string, data: unknown) {
    const to = peer;
    const task = outbound.then(async () => {
      if (!to || peer !== to || (type === "command" && !connected)) throw Error("Connection lost.");
      const header = { type, from: sid, to: to.sid };
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf.encode(JSON.stringify(header)) },
        to.keys.outgoing, utf.encode(JSON.stringify({ nonce: to.nonce, n: ++to.sent, data })));
      if (peer !== to) throw Error("Connection lost.");
      send({ ...header, thread: crypto.randomUUID(), id: crypto.randomUUID(), body: encode(iv) + encode(body) });
    });
    outbound = task.catch(() => {});
    return task;
  }
  async function receive(frame: Frame, ws: WebSocket) {
    if (frame.type === "challenge") {
      if (sid || !validSid(frame.sid)) throw Error("Invalid challenge.");
      sid = frame.sid;
      send({ type: "join", key: self.key, code, owner: pinned?.owner });
      return;
    }
    if (frame.type === "host") {
      if (pinned && (pinned.key !== frame.key || pinned.owner !== frame.owner)) throw Error("Unexpected computer.");
      if (peer || !sid || sid === frame.sid || !validSid(frame.sid) || frame.key === self.key ||
          typeof frame.owner !== "string" || !/^[a-f0-9]{64}$/.test(frame.owner)) throw Error("Invalid computer.");
      const keys = await trafficKeys(self.box, frame.key, "handshake", self.key, frame.key);
      if (ws === socket) peer = { sid: frame.sid, key: frame.key, owner: frame.owner, keys, nonce: crypto.randomUUID(), received: 0, sent: 0 };
      return;
    }
    const from = peer;
    if (!from || frame.from !== from.sid || frame.to !== sid) return;
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(frame.body.slice(0, 16)),
      additionalData: utf.encode(JSON.stringify({ type: frame.type, from: frame.from, to: sid })) }, from.keys.incoming, decode(frame.body.slice(16)));
    if (peer !== from) return;
    const { nonce, n, data } = JSON.parse(new TextDecoder().decode(plain)) as { nonce: string; n: number; data: Data };
    if (!Number.isSafeInteger(n) || n <= from.received || typeof nonce !== "string") throw Error("Repeated message.");
    const first = !from.received;
    if (first ? frame.type !== "proof" || !validSid(nonce) : nonce !== from.nonce) throw Error("Unexpected message.");
    from.received = n;
    if (first) {
      from.nonce = nonce + from.nonce;
      if (data?.owner !== from.owner || !data.ephemeral || !data.commit || !/^[a-f0-9]{64}$/.test(data.commit)) throw Error("Invalid pairing proof.");
      commit = data.commit;
      const session = await answer(data as Offer, from, self, sid, from.nonce);
      if (peer !== from) return;
      await seal("hello", session.hello);
      if (peer !== from) return;
      from.keys = session.keys;
      from.transcript = session.transcript;
      await seal("finish", { computer: 1, name: options.name, token, code });
    } else if (frame.type === "proof" && code) {
      // The computer chose `reveal` before it saw our nonce, so the relay cannot search for a matching code.
      if (typeof data?.reveal !== "string" || await digest(data.reveal) !== commit) throw Error("Invalid pairing proof.");
      const match = (await digest("ce-ade-v5:match:" + from.key + ":" + self.key + ":" + from.transcript + ":" + data.reveal)).slice(0, 8).toUpperCase();
      commit = "";
      if (peer === from) report("Compare this code with your computer and allow the connection there.", match);
    } else if (frame.type === "allow" && !connected) {
      if (!from.transcript || data?.computer !== 1 || (code && commit)) throw Error("Invalid pairing proof.");
      connected = true;
      attempt = 0;
      const name = typeof data.name === "string" ? data.name.slice(0, 40) : "";
      options.opened({ origin, owner: from.owner, key: from.key, name: name || "Computer" });
      report("Connected");
    } else if (frame.type === "update" && connected && data?.kind === "computer" && data.version === 1) options.packet(data.value);
  }
  function reset() {
    clearTimeout(watch);
    clearTimeout(retry);
    const ws = socket;
    sid = "";
    socket = peer = undefined;
    connected = false;
    commit = "";
    ws?.close();
  }
  function dial() {
    reset();
    if (stopped) return;
    const ws = socket = development ? development.socket(origin) : new WebSocket(origin.replace(/^http/, "ws") + "/api/v5/relay");
    let queue = Promise.resolve(), depth = 0;
    const arm = () => { clearTimeout(watch); watch = setTimeout(() => ws.close(), 35_000); };
    arm();
    ws.onmessage = event => {
      if (ws !== socket) return;
      arm();
      if (++depth > 64 || typeof event.data !== "string" || event.data.length > maxFrame) return ws.close();
      queue = queue.then(async () => {
        if (ws === socket) await receive(JSON.parse(event.data), ws);
      }).catch(() => ws.close()).finally(() => depth--);
    };
    ws.onclose = event => {
      if (ws !== socket) return;
      const refused = [4401, 4403, 1008].includes(event.code), offline = [4004, 4408].includes(event.code);
      reset();
      // A code works for one connection. A link works until someone used it.
      stopped = refused || (pairing && (offline || !!code || attempt > 3));
      const status = refused ? pairing ? "The code expired or the request was declined. Ask for a new one." : "This device no longer has access. Pair again."
        : offline ? pairing ? "That computer is offline, or remote access is turned off there." : "The computer is offline. Reconnecting…"
        : stopped ? "The connection was lost. Ask for a new code and try again." : "The relay is not reachable. Reconnecting…";
      if (!stopped) retry = setTimeout(dial, Math.min(15_000, 500 * 2 ** attempt++));
      report(status);
    };
  }
  // A phone suspends its connections. Pairing keeps the one that a person is comparing codes on.
  const resume = () => { if (!document.hidden && !stopped && !pairing) dial(); };
  function stop() {
    stopped = true;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", resume);
    reset();
  }
  return {
    seal, stop,
    start() {
      stopped = false;
      report("Connecting…");
      dial();
      if (typeof document !== "undefined") document.addEventListener("visibilitychange", resume);
    },
  };
}

/** Pairs once. Afterwards `relayLink` connects with the saved computer. Returns a function that cancels. */
export function pair(options: { self: Identity; name: string; origin: string; invitation: Invitation;
  update: (state: { status: string; match?: string; failed: boolean; confirm?: () => void }) => void; paired: (computer: Computer) => void }, development?: Development) {
  let done = false, cancelled = false;
  let comparison: string | undefined;
  const connection = connect({
    ...options, target: options.invitation, packet() {},
    changed({ status, match, closed }) {
      if (done || cancelled) return;
      comparison = match;
      options.update({ status, match, failed: closed });
    },
    opened(computer) {
      done = true;
      queueMicrotask(connection.stop);
      if ("code" in options.invitation) {
        if (!comparison || cancelled) return;
        options.update({
          status: "Continue only if you compared this code and approved it on your computer.",
          failed: false, match: comparison,
          confirm() {
            if (cancelled) return;
            cancelled = true;
            options.paired(computer);
          },
        });
      } else if (!cancelled) options.paired(computer);
    },
  }, development);
  connection.start();
  return () => { cancelled = true; connection.stop(); };
}

export function relayLink(self: Identity, name: string, computer: Computer, development?: Development): Link {
  let events: LinkEvents | undefined;
  const connection = connect({
    self, name, origin: computer.origin, target: { computer }, opened() {},
    changed({ status, connected }) { events?.status(status, connected); },
    packet(value) { events?.packet(value); },
  }, development);
  return {
    start(listener) {
      events = listener;
      connection.start();
      return () => { events = undefined; connection.stop(); };
    },
    send: packet => connection.seal("command", { kind: "computer", version: 1, value: packet }),
  };
}
