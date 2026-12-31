// One native daemon, a disposable profile and the production relay protocol.
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createRequire } from "node:module";
import { pairing } from "../companion/server/pairing.mjs";
import { control, identity, serve } from "./ce-ade-daemon.mjs";

export async function daemonFixture(root, exe, webviewKey, files = webviewKey ? "write" : "none", execution, git) {
  const directory = join(root, "keys");
  const project = join(root, "shared");
  await mkdir(project, { recursive: true });
  if (webviewKey) await writeFile(join(project, "host-only.txt"), "From the host", "utf8");
  const env = { ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root, CE_ADE_REMOTE_TEST: "1" };
  delete env.CE_ADE_DEV_PAIR;
  delete env.CE_ADE_DAEMON_FAKE;
  const self = await identity(directory);
  const hub = pairing([self.id]);
  const server = createServer();
  const { WebSocketServer } = createRequire(new URL("../companion/package.json", import.meta.url))("next/dist/compiled/ws/index.js");
  const invites = new WebSocketServer({ noServer: true });
  const clients = new Set(["/invite", "/phone"]);
  server.on("upgrade", (request, socket, head) => {
    if (request.url === "/invite" || request.url === "/phone") {
      if (!webviewKey || request.headers["sec-websocket-protocol"] !== "pair-" + webviewKey
        || request.headers.origin !== "http://tauri.localhost" || !clients.delete(request.url)) return socket.destroy();
      invites.handleUpgrade(request, socket, head, client => {
        control(directory, "invite", { allow: ["agents", "approve", "main"] }).then(value => client.send(value), () => client.close());
      });
    } else hub.handleUpgrade(request, socket, head, client => hub.emit("connection", client, request));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  const dev = {
    loopback: () => new WebSocket("ws://127.0.0.1:" + port),
    listen: () => () => {}, offline: () => false, beforeSend: async () => "send",
  };
  let host;
  const close = () => {
    host?.stop();
    for (const endpoint of [hub, invites]) {
      for (const socket of endpoint.clients) socket.terminate();
      endpoint.close();
    }
    server.close();
  };
  try {
    const options = { directory, projects: [project], env, exe, files, execution, git,
      origin: "http://127.0.0.1:1425", name: "Build server", edit: true };
    host = await serve(options, dev);
    for (let i = 0; !host.status().ready; i++) {
      if (i > 200) throw Error("Daemon did not register with the local relay.");
      await sleep(25);
    }
    return { close, directory, project, port, dev, options };
  } catch (error) {
    close();
    throw error;
  }
}
