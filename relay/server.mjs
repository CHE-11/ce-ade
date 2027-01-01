import { createServer } from "node:http";
import { isIP } from "node:net";
import { pathToFileURL } from "node:url";
import { pairing } from "./pairing.mjs";

export function createRelay({ owners = [], companion, digitalOcean = false, dev = false } = {}) {
  if (companion) {
    const url = new URL(companion);
    if (url.origin !== companion || (url.protocol !== "https:" &&
        !(dev && url.protocol === "http:" && url.hostname === "127.0.0.1"))) {
      throw Error("COMPANION_ORIGIN must be the exact HTTPS origin of the static site.");
    }
  }
  if (owners.some(id => !/^[a-f0-9]{64}$/.test(id))) {
    throw Error("Check the relay registration settings.");
  }
  const hub = pairing(owners);
  const server = createServer((req, res) => {
    const healthy = req.method === "GET" && req.url === "/healthz";
    res.writeHead(healthy ? 200 : 404, {
      "Content-Type": "text/plain", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    }).end(healthy ? "ok" : "");
  });
  server.on("upgrade", (req, socket, head) => {
    // Native clients send no Origin. Browser admission is separate from device authentication.
    const origin = req.headers.origin;
    if (req.url !== "/api/v5/relay" || req.method !== "GET" ||
        (origin !== undefined && (!companion || origin !== companion))) {
      socket.on("error", () => socket.destroy());
      return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n", () => socket.destroy());
    }
    // Enable only behind the managed ingress, never on a directly reachable port.
    const address = digitalOcean ? req.headers["do-connecting-ip"] : undefined;
    const ip = typeof address === "string" && isIP(address) ? address : req.socket.remoteAddress;
    hub.handleUpgrade(req, socket, head, ws => hub.emit("connection", ws, req, ip));
  });
  server.on("close", () => hub.close());
  return { server, hub };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const dev = process.argv.includes("--dev");
  const digitalOcean = process.env.TRUST_DO_INGRESS === "true";
  if (digitalOcean) {
    console.warn("TRUST_DO_INGRESS is enabled: keep this port behind DigitalOcean ingress so client addresses cannot be forged.");
  }
  const { server } = createRelay({
    dev, owners: (process.env.COMPANION_DESKTOP_IDS || "").split(",").map(id => id.trim()).filter(Boolean),
    companion: process.env.COMPANION_ORIGIN || (dev ? "http://127.0.0.1:3000" : undefined),
    digitalOcean,
  });
  server.listen(Number(process.env.PORT || (dev ? 3001 : 3000)), dev ? "127.0.0.1" : "0.0.0.0",
    () => console.log("Relay listening on port " + server.address().port));
}
