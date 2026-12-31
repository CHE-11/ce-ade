import { createServer } from "node:http";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { expect, it } from "vitest";
import { pairing } from "../../server/pairing.mjs";
import { issueEnrollment } from "../../server/enroll.mjs";
import { hostLink, hostToken } from "../../src/lib/host-invite";
import { invitation } from "../../src/lib/daemon";

function device() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const der = publicKey.export({ type: "spki", format: "der" });
  return { privateKey, id: createHash("sha256").update(der).digest("hex"), publicKey: der.toString("base64"),
    key: der.subarray(-65).toString("base64") };
}

it("compresses a full invitation to a fragment while pinning both host keys", () => {
  const host = device();
  const origin = "https://relay.example.org";
  const tuple = [origin, host.id, host.key, randomBytes(32).toString("base64url")];
  const token = "ce-ade-v1." + Buffer.from(JSON.stringify(tuple)).toString("base64url");
  const link = new URL(hostLink(token));
  expect(link.href.length).toBeLessThanOrEqual(230);
  expect(link.search).toBe("");
  expect(link.pathname).toBe("/");
  expect(invitation(hostToken(origin, link.hash))).toEqual(invitation(token));
  expect(() => hostToken(origin, link.hash.slice(1))).toThrow();
  expect(() => hostToken("http://relay.example.org", link.hash)).toThrow();
});

it("enrolls only the signed host, limits failed registrations and preserves static registrations", async () => {
  const existing = device(), host = device(), other = device();
  const secret = randomBytes(32).toString("hex");
  const grant = issueEnrollment(host.id, secret);
  const server = createServer();
  let hub = pairing([existing.id], secret);
  server.on("upgrade", (req, socket, head) => hub.handleUpgrade(req, socket, head, (ws: WebSocket) => hub.emit("connection", ws, req)));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "ws://127.0.0.1:" + (server.address() as { port: number }).port + "/api/v3/relay";
  async function register(peer: ReturnType<typeof device>, enrollment?: string, signer = peer) {
    const socket = new WebSocket(url);
    const [event] = await once(socket, "message");
    const { sid } = JSON.parse(event.data);
    const signature = sign("sha256", Buffer.from("ce-ade-v3:" + sid + ":" + peer.key),
      { key: signer.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
    const code = new Promise<number>(resolve => {
      socket.onclose = e => resolve(e.code);
      socket.onmessage = e => { if (JSON.parse(e.data).type === "registered") socket.close(1000); };
    });
    socket.send(JSON.stringify({ type: "register", enrollment, signature, publicKey: peer.publicKey, key: peer.key }));
    return code;
  }
  try {
    expect(await register(host)).toBe(4401);
    expect(await register(other, grant)).toBe(4401);
    expect(await register(host, grant, other)).toBe(4401);
    expect(await register(host, grant)).toBe(1000);
    hub.close();
    hub = pairing([existing.id], secret);
    expect(await register(host, grant)).toBe(1000);
    for (let i = 0; i < 12; i++) expect(await register(other, grant)).toBe(4401);
    expect(await register(other, grant)).toBe(1008);
    expect(await register(existing)).toBe(1000);
    hub.close();
    hub = pairing([], randomBytes(32).toString("hex"));
    expect(await register(host, grant)).toBe(4401);
  } finally {
    hub.close();
    server.close();
  }
});
