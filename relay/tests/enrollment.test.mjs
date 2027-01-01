import { createServer } from "node:http";
import { device, registration } from "./identity.mjs";
import { once } from "node:events";
import { it } from "node:test";
import assert from "node:assert/strict";
import { pairing } from "../pairing.mjs";

it("requires an allowed computer ID and its fresh signature, and limits unknown computers", async () => {
  const host = device(), other = device();
  const server = createServer();
  let hub = pairing([host.id]);
  server.on("upgrade", (req, socket, head) => hub.handleUpgrade(req, socket, head, ws => hub.emit("connection", ws, req)));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "ws://127.0.0.1:" + server.address().port + "/api/v5/relay";
  async function register(peer, change = () => {}) {
    const socket = new WebSocket(url);
    const [event] = await once(socket, "message");
    const { sid } = JSON.parse(event.data);
    const frame = registration(peer, sid);
    change(frame, sid);
    const code = new Promise(resolve => {
      socket.onclose = e => resolve(e.code);
      socket.onmessage = e => { if (JSON.parse(e.data).type === "registered") socket.close(1000); };
    });
    socket.send(JSON.stringify(frame));
    return code;
  }
  try {
    for (const field of ["signature", "pqSignature", "pq", "publicKey"]) {
      assert.equal(await register(host, f => { delete f[field]; }), 4401);
      assert.equal(await register(host, (f, sid) => { f[field] = registration(other, sid)[field]; }), 4401);
    }
    assert.equal(await register(host, f => Object.assign(f, registration(host, "stale"))), 4401);
    assert.equal(await register(host), 1000);
    hub.close();
    hub = pairing([host.id]);
    assert.equal(await register(host), 1000);
    for (let i = 0; i < 12; i++) assert.equal(await register(other), 4401);
    assert.equal(await register(other), 1008);
    assert.equal(await register(host), 1000);
    hub.close();
    // A known ID is public, so its failed signatures are limited before verification.
    hub = pairing([host.id]);
    for (let i = 0; i < 12; i++) assert.equal(await register(host, f => { f.signature = registration(other, "x").signature; }), 4401);
    assert.equal(await register(host), 1008);
    hub.close();
    hub = pairing([]);
    assert.equal(await register(host), 4401);
  } finally {
    hub.close();
    server.close();
  }
});
