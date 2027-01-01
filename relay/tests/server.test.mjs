import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { device, registration } from "./identity.mjs";
import { createRelay } from "../server.mjs";

const companion = "https://phone.example.org";

async function start(t, owners = []) {
  const { server, hub } = createRelay({ companion, owners });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    for (const client of hub.clients) client.terminate();
    server.close();
  });
  return "http://127.0.0.1:" + server.address().port;
}

test("the relay serves health only and checks browser origins before upgrading", async t => {
  const origin = await start(t);
  assert.equal(await (await fetch(origin + "/healthz")).text(), "ok");
  for (const path of ["/", "/build.json", "/sw.js", "/api/v5/relay"]) {
    assert.equal((await fetch(origin + path)).status, 404);
  }
  for (const [path, source] of [["/api/v3/relay", companion], ["/api/v4/relay", companion], ["/api/v5/relay", "null"],
    ["/api/v5/relay", "https://other.example.org"]]) {
    const socket = new WebSocket(origin + path, { origin: source });
    await assert.rejects(once(socket, "open"), /403/);
  }
  const phone = new WebSocket(origin + "/api/v5/relay", { origin: companion });
  assert.equal((await frame(phone)).type, "challenge");
  phone.close();
});

async function frame(socket) {
  const [data] = await once(socket, "message");
  return JSON.parse(data);
}

test("application frames are refused until a registered computer approves the peer", { timeout: 5000 }, async t => {
  const identity = device();
  const { id: owner, key } = identity;
  const url = await start(t, [owner]) + "/api/v5/relay";
  const agent = new WebSocket(url);
  const { sid } = await frame(agent);
  agent.send(JSON.stringify(registration(identity, sid)));
  assert.equal((await frame(agent)).type, "registered");
  const phone = new WebSocket(url, { origin: companion });
  const { sid: from } = await frame(phone);
  const joined = frame(agent);
  phone.send(JSON.stringify({ type: "join", owner, key }));
  assert.equal((await frame(phone)).type, "host");
  assert.equal((await joined).type, "join");
  const next = frame(agent);
  phone.send(JSON.stringify({ type: "command", from, to: sid, thread: randomUUID(), id: randomUUID(), body: "A".repeat(48) }));
  assert.equal((await once(phone, "close"))[0], 1008);
  assert.equal((await next).type, "leave");
  agent.close();
});

function until(socket, type) {
  return new Promise(resolve => {
    const listen = data => {
      const f = JSON.parse(data);
      if (f.type === type) { socket.off("message", listen); resolve(f); }
    };
    socket.on("message", listen);
  });
}

async function agentOn(url, identity) {
  const agent = new WebSocket(url);
  const { sid } = await frame(agent);
  agent.send(JSON.stringify(registration(identity, sid)));
  assert.equal((await frame(agent)).type, "registered");
  return { agent, sid };
}

async function phoneOn(url, join) {
  const phone = new WebSocket(url, { origin: companion });
  const { sid } = await frame(phone);
  phone.send(JSON.stringify({ type: "join", key: device().key, ...join }));
  return { phone, sid };
}

test("handshake frames carry only the envelope and a waiting phone cannot misaddress", { timeout: 5000 }, async t => {
  const identity = device();
  const url = await start(t, [identity.id]) + "/api/v5/relay";
  const { agent, sid: host } = await agentOn(url, identity);
  const joined = frame(agent);
  const { phone, sid } = await phoneOn(url, { owner: identity.id });
  assert.equal((await frame(phone)).type, "host");
  assert.equal((await joined).type, "join");
  const proof = frame(phone);
  agent.send(JSON.stringify({ type: "proof", from: host, to: sid, body: "A", extra: "leak" }));
  assert.deepEqual(await proof, { type: "proof", from: host, to: sid, body: "A" });
  phone.send(JSON.stringify({ type: "hello", from: sid, to: randomUUID(), body: "A" }));
  assert.equal((await once(phone, "close"))[0], 1008);
  agent.close();
});

test("joins without a code are limited per address", { timeout: 10000 }, async t => {
  const identity = device();
  const url = await start(t, [identity.id]) + "/api/v5/relay";
  const { agent } = await agentOn(url, identity);
  for (let i = 0; i < 30; i++) {
    const { phone } = await phoneOn(url, { owner: identity.id });
    assert.equal((await frame(phone)).type, "host");
    phone.close();
    await once(phone, "close");
  }
  const { phone } = await phoneOn(url, { owner: identity.id });
  assert.equal((await once(phone, "close"))[0], 1008);
  agent.close();
});

test("a full computer keeps its invitation", { timeout: 10000 }, async t => {
  const identity = device();
  const url = await start(t, [identity.id]) + "/api/v5/relay";
  const { agent } = await agentOn(url, identity);
  const phones = [];
  for (let i = 0; i < 24; i++) {
    const { phone } = await phoneOn(url, { owner: identity.id });
    assert.equal((await frame(phone)).type, "host");
    phones.push(phone);
  }
  const offered = until(agent, "offered");
  agent.send(JSON.stringify({ type: "invite", code: "123456789", token: randomUUID() }));
  await offered;
  const { phone: full } = await phoneOn(url, { code: "123456789" });
  assert.equal((await once(full, "close"))[0], 4004);
  const left = until(agent, "leave");
  phones.pop().close();
  await left;
  const { phone: invited } = await phoneOn(url, { code: "123456789" });
  assert.equal((await frame(invited)).type, "host");
  for (const phone of [...phones, invited]) phone.close();
  agent.close();
});
