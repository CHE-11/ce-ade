import { createRoot } from "react-dom/client";
import { relayClient } from "../../companion/src/lib/relay";
import type { DevPairLaunch, WorkspacePreview } from "../../types/git";
import { DevPairPanel } from "@/components/Panels/ConnectPanel/DevPairPanel";
import { DaemonPanel } from "@/components/Panels/ConnectPanel/DaemonPanel";
import { RemoteWorkspaceButton } from "@/components/Panels/ConnectPanel/RemoteWorkbench";
import { WorkspaceHosting } from "@/components/Panels/ConnectPanel/WorkspaceHosting";
import { DaemonPanel as PhonePanel } from "../../companion/src/components/DaemonPanel";
import { monaco } from "@/lib/monaco/setup";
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
  const invite = (route: string) => new Promise<string>((resolve, reject) => {
    const socket = new Socket(url + route, "pair-" + key);
    socket.onmessage = event => { resolve(event.data); socket.close(); };
    socket.onclose = () => reject(Error("Could not get the test invitation."));
  });
  const token = await invite("/invite");
  const host = document.body.appendChild(document.createElement("div"));
  host.className = "bg-zinc-950 p-3 text-xs text-zinc-100 [overflow-wrap:anywhere]";
  const root = createRoot(host);
  const development = {
    loopback: () => new Socket(url), offline: () => false, listen: () => () => {}, beforeSend: async () => "send" as const,
  };
  const laptop = <DaemonPanel name="Test controller" development={development}/>;
  root.render(<RemoteWorkspaceButton id="fixture-open-host"/>);
  await until("welcome access without a checkout", () => document.getElementById("fixture-open-host"));
  const launch = document.getElementById("fixture-open-host")!;
  check(!document.getElementById("daemon-panel"), "A hidden workspace client was already mounted");
  launch.focus();
  launch.click();
  await until("host invitation dialog", () => document.querySelector("#projects-host-view[open] #daemon-token"));
  const back = new KeyboardEvent("keydown", { altKey: true, key: "ArrowLeft", bubbles: true, cancelable: true });
  document.getElementById("remote-host-picker")!.dispatchEvent(back);
  await until("local focus restored on return", () => document.activeElement === launch && !document.getElementById("daemon-panel"));
  const owner = (id: string) => document.getElementById("host-" + id);
  let running = false;
  let pending = false;
  let access = "";
  const project = "D:\\projects\\" + "Long name ".repeat(12);
  root.render(<WorkspaceHosting name="Host" origin="https://relay.example" request={async request => {
    if (request.action === "start") running = true;
    if (request.action === "stop") running = false;
    if (request.action === "invite") {
      pending = true;
      access = JSON.stringify(request);
    }
    if (request.action === "cancelInvitation") pending = false;
    return {
      id: "a".repeat(64), login: false, enrolled: true, invitationPending: pending,
      running, ready: running, status: running ? "Connected" : "Stopped",
      devices: [], workspaces: [{ id: "main-1", name: "Main", project }],
      settings: { name: "Host", origin: "https://relay.example", projects: [project], edit: false,
        files: "read", git: { commit: false, merge: false, publish: false }, execution: { tasks: [], terminal: false } },
      // Phone QR links must use HTTPS even though this isolated relay uses loopback.
      token: pending ? "ce-ade-v1." + btoa(JSON.stringify([
        "https://relay.example", "a".repeat(64), "B" + "A".repeat(86) + "=", "x".repeat(43),
      ])).replace(/=+$/, "") : undefined,
    };
  }}/>);
  await until("host controls", () => owner("controls-title"));
  owner("controls-title")!.click();
  await until("host settings", () => owner("start"));
  layout();
  owner("start")!.click();
  await until("owner scopes", () => owner("scope"));
  const scope = owner("scope") as HTMLSelectElement;
  scope.value = "main-1";
  scope.dispatchEvent(new Event("change", { bubbles: true }));
  await until("owner grants", () => owner("issue"));
  check(!owner("right-write") && !owner("right-terminal"), "Owner limits must restrict grants");
  owner("right-read")!.click();
  await until("read selected", () => owner("right-read")?.matches(":checked"));
  owner("issue")!.click();
  await until("one-time invitation", () => owner("qr-data"));
  check(access === JSON.stringify({ action: "invite", projects: [], workspaces: ["main-1"], allow: ["read"] }),
    "Pairing silently expanded device access");
  layout();
  owner("cancel-invite")!.click();
  await until("invitation withdrawn", () => !owner("token") && owner("issue"));
  owner("stop")!.click();
  await until("explicit stop", () => owner("confirm-action"));
  check(running, "Host stopped before confirmation");
  owner("confirm-action")!.click();
  await until("host stopped", () => !running && owner("start"));
  root.render(laptop);
  const get = (id: string) => document.getElementById("daemon-" + id);
  function layout() {
    for (const mode of ["light", "dark"] as const) {
      applyAppearance("zinc", mode);
      for (const width of [264, 720]) {
        host.style.width = width + "px";
        const bounds = host.getBoundingClientRect();
        for (const el of host.querySelectorAll<HTMLElement>("button,select,textarea,input")) {
          if (el.closest("[hidden]")) continue;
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
  press("files-tab");
  const fileButton = () => Array.from(host.querySelectorAll("button")).find(el => el.textContent === "host-only.txt");
  await until("host file listing", fileButton);
  fileButton()!.click();
  const remoteModel = () => monaco.editor.getModels().find(m => m.uri.scheme === "ce-ade-remote");
  await until("host-only file", () => remoteModel()?.getValue() === "From the host");
  remoteModel()!.setValue("Edited remotely");
  const save = () => host.querySelector<HTMLButtonElement>('[id$="-save"]:enabled');
  await until("remote save enabled", save);
  save()!.click();
  await until("host saved", () => host.textContent?.includes("host-only.txt · Saved"));
  remoteModel()!.setValue("Laptop draft");
  await until("laptop has a local edit", save);
  press("chats-tab");
  await until("chat controls", () => get("new")?.matches(":enabled"));
  press("new");
  await until("new chat", () => get("transcript")?.textContent?.includes("Send a message"));
  const input = get("message") as HTMLTextAreaElement;
  check(document.activeElement === input, "Composer should have focus");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Look at @host-only");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await until("mentions match only the agent project", () => get("mention-0")?.textContent === "host-only.txt");
  input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
  await until("quoted host mention", () => input.value === 'Look at @"host-only.txt" ');
  check(!get("stop"), "Selecting a filename sent a prompt");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "say Connected\nask edit ran.txt\nquestion Continue?\nsay Finished");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await until("ready to send", () => get("send")?.matches(":enabled"));
  input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
  await until("approval", () => get("decision-0-once"));
  layout();
  press("disconnect");
  await until("laptop disconnected", () => get("reconnect"));
  const picker = get("host") as HTMLSelectElement;
  const pairedHost = picker.value;
  check(/^[a-f0-9]{64}$/.test(pairedHost), "Host selector lost the paired identity");
  picker.value = "add";
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  await until("add a second computer", () => get("token"));
  picker.value = pairedHost;
  picker.dispatchEvent(new Event("change", { bubbles: true }));
  await until("selected original host without pairing again", () => get("reconnect") && !get("token"));
  root.render(<PhonePanel name="Test phone" development={development}/>);
  await until("separate phone identity", () => get("token"));
  (get("token") as HTMLInputElement).value = await invite("/phone");
  press("connect");
  const chatRow = () => host.querySelector<HTMLButtonElement>("[id^=daemon-open-]");
  await until("phone has the laptop chat", chatRow);
  document.getElementById("workspace-inbox-title")!.click();
  const waiting = () => host.querySelector<HTMLButtonElement>("#workspace-inbox-hosts button");
  await until("approval in phone inbox", () => waiting()?.textContent?.includes("Needs a response"));
  waiting()!.click();
  await until("phone recovered the approval", () => get("decision-0-once"));
  check(get("mode-ask") && get("mode-plan") && get("mode-build"), "Host did not offer agent modes");
  press("decision-0-once");
  await until("question", () => get("decision-0-submit")?.matches(":enabled"));
  (host.querySelector("input[type=radio]") as HTMLInputElement).click();
  press("decision-0-submit");
  await until("finished reply", () => get("transcript")?.textContent?.includes("Yes") && !get("stop"));
  press("back");
  await until("saved chat", () => host.querySelector("[id^=daemon-open-]"));
  press("files-tab");
  await until("phone listing without laptop drafts", fileButton);
  fileButton()!.click();
  const phoneFile = () => host.querySelector<HTMLTextAreaElement>('textarea[id$="-editor-0"]');
  await until("phone sees the saved version", () => phoneFile()?.value === "Edited remotely");
  host.querySelector<HTMLButtonElement>('button[id$="-remove"]:enabled')!.click();
  await until("phone delete confirmation", () => host.querySelector('button[id$="-confirm"]:enabled'));
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(phoneFile(), "Saved from phone");
  phoneFile()!.dispatchEvent(new Event("input", { bubbles: true }));
  await until("phone save enabled", save);
  check(host.querySelector('button[id$="-confirm"]:disabled') && host.querySelector('[id$="-stale"]'),
    "A pending deletion can drop a newer edit");
  host.querySelector<HTMLButtonElement>('form[id$="-modify"] button[id$="-cancel"]')!.click();
  save()!.click();
  await until("phone saved", () => host.textContent?.includes("host-only.txt · Saved"));
  press("disconnect");
  await until("phone disconnected", () => get("reconnect"));
  root.render(laptop);
  await until("reconnect control", () => get("reconnect") && !get("token"));
  await new Promise(resolve => requestAnimationFrame(resolve));
  press("reconnect");
  await until("restored chat list", () => host.querySelector("[id^=daemon-open-]"));
  press("files-tab");
  await until("recovered laptop draft", () => remoteModel()?.getValue() === "Laptop draft");
  await until("compared with phone save", () => host.querySelector('[id$="-remote"]')?.textContent?.includes("Saved from phone"));
  check(!save() && host.querySelector('[id$="-base"]')?.textContent?.includes("Edited remotely"), "Stale draft can overwrite phone");
  host.querySelector<HTMLButtonElement>('[id$="-resolve-1"]')!.click();
  await until("accepted host copy", () => remoteModel()?.getValue() === "Saved from phone");
  await until("draft cleared", () => !Object.keys(localStorage).some(key => key.startsWith("ce-ade.draft.v1.")));
  press("chats-tab");
  await until("restored laptop chat", chatRow);
  (host.querySelector("[id^=daemon-open-]") as HTMLElement).click();
  await until("restored answer", () => get("transcript")?.textContent?.includes("Yes"));
  host.style.width = "1080px";
  root.render(<DaemonPanel name="Test controller" development={development} wide/>);
  await until("files beside the recovered chat", () => get("transcript") && get("files-tab") && remoteModel());
  for (const mode of ["light", "dark"] as const) {
    applyAppearance("zinc", mode);
    const chat = get("transcript")!.getBoundingClientRect();
    const editor = host.querySelector('[id$="-editor-0"]')!.getBoundingClientRect();
    check(editor.width > 300 && chat.left >= editor.right && host.scrollWidth <= host.clientWidth + 1,
      mode + " split workspace panes overlap");
  }
  get("message")!.dispatchEvent(new KeyboardEvent("keydown", { key:"p", ctrlKey:true, bubbles:true, cancelable:true }));
  await until("keyboard host file search", () => document.activeElement?.id.endsWith("-query"));
  check(get("transcript")?.textContent?.includes("Yes"), "Quick open lost the active chat");
  check(get("model-0")?.textContent === "fixture", "Host model choices were not available on reconnect");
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
