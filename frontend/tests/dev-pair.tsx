import { createRoot } from "react-dom/client";
import { relayClient } from "../../companion/src/lib/relay";
import type { DevPairLaunch, WorkspacePreview } from "../../types/git";
import { DevPairPanel } from "@/components/Panels/ConnectPanel/DevPairPanel";
import { DaemonPanel } from "@/components/Panels/ConnectPanel/DaemonPanel";
import { applyAppearance } from "@/lib/appearance";
import { startPair } from "@/lib/dev-pair";
import { connectComputers, exchange } from "@/lib/stores/remote-computers";
import { computerFiles } from "@/lib/git-client";
import { Workspaces } from "@/lib/remote/workspaces";
import "@/index.css";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

let nativeFailure: Error | undefined;
async function until(description: string, test: () => unknown, timeout = 15000) {
  const end = performance.now() + timeout;
  while (!test()) {
    if (nativeFailure) throw nativeFailure;
    check(performance.now() < end, "Timed out waiting for " + description);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

function control(id: string) {
  const element = document.getElementById("dev-pair-" + id);
  check(element && element.getClientRects().length && !element.matches(":disabled"), "Unavailable control " + id);
  return element;
}

function click(id: string) {
  control(id).dispatchEvent(new PointerEvent("click", { pointerType: "mouse", bubbles: true, cancelable: true }));
}

function checkPanel(host: HTMLElement) {
  const colors = new Set<string>();
  for (const mode of ["light", "dark"] as const) {
    applyAppearance("zinc", mode);
    colors.add(getComputedStyle(control("title")).color);
    for (const width of [264, 720]) {
      host.style.width = width + "px";
      const bounds = host.getBoundingClientRect();
      for (const el of host.querySelectorAll<HTMLElement>("button, select, summary")) {
        const box = el.getBoundingClientRect();
        check(box.width && box.left >= bounds.left - 1 && box.right <= bounds.right + 1,
          mode + " " + width + "px clipped " + el.id);
      }
      check(host.scrollWidth <= host.clientWidth + 1, mode + " " + width + "px overflow");
      checkLog();
    }
  }
  check(colors.size === 2, "Theme failed to update panel text");
}

function checkLog() {
  click("log");
  const summary = control("log");
  const list = summary.nextElementSibling as HTMLElement;
  const details = summary.closest("details")!;
  check(details.open, "Pointer did not open the communication log");
  list.focus();
  check(document.activeElement === list, "Cannot focus the log");
  list.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  check(!details.open, "Escape did not close the log");
  check(document.activeElement === summary, "Escape did not restore log focus");
}

async function daemonChat(Socket: typeof WebSocket, port: number, key: string) {
  const url = "ws://127.0.0.1:" + port;
  const token = await new Promise<string>((resolve, reject) => {
    const socket = new Socket(url + "/invite", "pair-" + key);
    socket.onmessage = event => { resolve(event.data); socket.close(); };
    socket.onclose = () => reject(Error("Could not get the test invitation."));
  });
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "bg-zinc-950 p-3 text-xs text-zinc-100 [overflow-wrap:anywhere]";
  const root = createRoot(host);
  root.render(<DaemonPanel name="Test controller" development={{
    loopback: () => new Socket(url), offline: () => false, listen: () => () => {}, beforeSend: async () => "send",
  }}/>);
  const get = (id: string) => document.getElementById("daemon-" + id);
  function layout() {
    for (const mode of ["light", "dark"] as const) {
      applyAppearance("zinc", mode);
      for (const width of [264, 720]) {
        host.style.width = width + "px";
        const bounds = host.getBoundingClientRect();
        for (const el of host.querySelectorAll<HTMLElement>("button,select,textarea,input")) {
          const rect = el.getBoundingClientRect();
          check(rect.width && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1, mode + " clipped " + el.id);
        }
        check(host.scrollWidth <= host.clientWidth + 1, mode + " server view overflow");
      }
    }
  }
  function press(id: string) {
    const el = get(id);
    check(el && !el.matches(":disabled"), "Unavailable server action " + id);
    el.dispatchEvent(new PointerEvent("click", { bubbles: true, cancelable: true, pointerType: "mouse" }));
  }
  await until("server token input", () => get("token"));
  const help = get("help") as HTMLDetailsElement;
  help.querySelector("summary")!.click();
  check(help.open, "Server setup help did not open");
  for (const command of ["id", "serve", "token"]) {
    check(help.innerText.includes("ce-ade daemon " + command), "Missing server command " + command);
  }
  layout();
  help.querySelector("summary")!.click();
  const field = get("token") as HTMLInputElement;
  field.value = "wrong";
  press("connect");
  await until("invalid token feedback", () => get("error"));
  field.value = token;
  press("connect");
  await until("server agent", () => get("new"));
  check(!localStorage.getItem("daemon.remote.v1")?.includes(token), "Saved the invitation");
  layout();
  press("new");
  await until("new chat", () => get("transcript")?.textContent?.includes("Send a message"));
  const input = get("message") as HTMLTextAreaElement;
  check(document.activeElement === input, "Composer should have focus");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "say Connected\nask edit ran.txt\nquestion Continue?\nsay Finished");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await until("ready to send", () => get("send")?.matches(":enabled"));
  input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
  await until("approval", () => get("decision-0-once"));
  layout();
  press("decision-0-once");
  await until("question", () => get("decision-0-submit")?.matches(":enabled"));
  (host.querySelector("input[type=radio]") as HTMLInputElement).click();
  press("decision-0-submit");
  await until("finished reply", () => get("transcript")?.textContent?.includes("Yes") && !get("stop"));
  press("back");
  await until("saved chat", () => host.querySelector("[id^=daemon-open-]"));
  press("disconnect");
  await until("reconnect control", () => get("reconnect"));
  press("reconnect");
  await until("restored chat list", () => host.querySelector("[id^=daemon-open-]"));
  (host.querySelector("[id^=daemon-open-]") as HTMLElement).click();
  await until("restored answer", () => get("transcript")?.textContent?.includes("Yes"));
  root.unmount();
  host.remove();
}

export async function run(args: DevPairLaunch & { port: number; sample: string; daemonPort: number }) {
  const times: Record<string, number> = {};
  async function time<T>(name: string, task: () => Promise<T>) {
    const start = performance.now();
    const result = await task().catch(error => { throw Error(name + " failed. " + error); });
    times[name] = Math.round(performance.now() - start);
    return result;
  }

  // The fixture uses a random loopback port and cannot contact the open development pair.
  const Socket = window.WebSocket;
  window.WebSocket = class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      const target = new URL(url);
      check(target.origin === "ws://127.0.0.1:1425", "Unexpected test connection");
      target.port = String(args.port);
      super(target, protocols);
    }
  };
  // Report the local cause inside the failing process, before the relay redacts it.
  const workspaces = new Workspaces(exchange, localStorage, async (context, action) => {
    try { return await computerFiles.workspace(context, action); }
    catch (error) {
      nativeFailure = Error(args.role + " " + action.op + " failed. " + error);
      throw nativeFailure;
    }
  });
  exchange.workspaces = workspaces;
  const pair = await startPair(args);
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "bg-zinc-950 p-3 text-xs text-zinc-100";
  createRoot(host).render(<DevPairPanel pair={pair} />);
  const relay = relayClient({
    origin: pair.origin, self: pair.self, name: pair.label, development: pair.transport,
    phones: [], computers: exchange, update: pair.status,
  });
  connectComputers(pair.origin, pair.self, pair.label, pair.transport);
  pair.attach(relay);
  relay.start();
  const connected = () => Object.values(pair.snapshot().state).every(value => value === "Connected");
  await until("both panels to connect", () => connected() && document.getElementById("dev-pair-folders"));
  checkPanel(host);
  const peer = exchange.devices[0];
  check(peer && !peer.workspaceView, "Expected a new unapproved workspace");
  click("folders");
  await until("folder permission", () => peer.workspaceView);
  if (pair.role === "agent") {
    await until("incoming Git workspace", () => workspaces.rows.some(row => row.ready), 75000);
    await until("Controller to finish the return transfer", () => pair.snapshot().network.latency === 50, 30000);
    return;
  }

  const granted = () => workspaces.available(peer).send && workspaces.available(peer).bring;
  await until("both grants", granted);
  const row = await time("prepare", () => workspaces.prepare(peer, pair.project));
  await time("send", () => workspaces.resume(row, "test-owner"));
  const stop = workspaces.watch(row);
  await until("Agent snapshot", () => row.agent?.changes.some(file => file.path === "README.md"));
  const file = await time("preview", () => workspaces.read<WorkspacePreview>(row, {
    op: "preview", path: "README.md", view: "file",
  }));
  check(file.text?.trim() === args.sample.trim(), "Remote working change was lost");
  click("toggle-agent");
  await until("stale snapshot", () => !connected() && row.stale && control("toggle-agent").textContent === "Reconnect");
  await time("reconnect", async () => {
    click("toggle-agent");
    await until("recovered snapshot", () => connected() && granted() && !row.stale);
  });
  stop();
  await time("bring", () => workspaces.bring(row));
  check(row.incoming && !row.transfer, "Missing return receipt");
  check(pair.snapshot().log.some(entry => entry.label === "Workspace block"), "Missing handoff log");
  const latency = control("latency") as HTMLSelectElement;
  latency.value = "50";
  latency.dispatchEvent(new Event("change", { bubbles: true }));
  await until("latency change", () => pair.snapshot().network.latency === 50);
  await time("headless", () => daemonChat(Socket, args.daemonPort, args.key));
  return times;
}
