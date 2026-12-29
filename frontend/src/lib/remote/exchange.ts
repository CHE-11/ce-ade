import type { Computer, ComputerLink } from "../../../../companion/src/lib/relay";
import type { ComputerResult, ComputerSelection, ExchangeFile, ExchangeNative } from "../../../../types/git";
import { actions, chunkBytes, denied, packet, permits, required, sizeOf, uuid, type AgentReadiness, type Offer, type Packet, type Rules } from "./protocol";

export type Device = Computer & {
  id: string; revision: number; rules: Rules; lastSeen: number; paused: boolean;
  inbox: string; project: string | null; provider: "" | "codex" | "claude"; edit: boolean;
  limit: number; count: number;
};
type Receipt = { peer: string; id: string; revision: number; responses: boolean };
export type Item = Receipt & {
  name: string; incoming: boolean; owner: string; prompt: string; files: ExchangeFile[];
  state: "approval" | "waiting" | "sending" | "receiving" | "accepted" | "queued" | "running" |
    "done" | "failed" | "unknown" | "cancelled" | "stopping";
  progress: number; text: string; seq: number; error?: string;
  path?: string; result?: ComputerResult; accepted?: boolean;
};
type Active = {
  item: Item; link: ComputerLink; token?: string; indices?: number[]; step: number; busy: boolean;
  timer?: ReturnType<typeof setTimeout>; resolve?: (accepted: boolean) => void;
};
type Published = { item: Item; timer?: ReturnType<typeof setTimeout> };
const key = (peer: string, id: string) => peer + "/" + id;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);

export class Exchange {
  devices: Device[] = [];
  links = new Map<string, ComputerLink>();
  readiness = new Map<string, AgentReadiness>();
  history: Item[] = [];
  private receipts: Receipt[] = [];
  private active = new Map<string, Active>();
  private streams = new Map<string, Published>();
  private jobs = new Map<string, Promise<void>>();
  private namespace = "";
  private nextFrame = 0;
  constructor(private native: ExchangeNative, private storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, public changed: () => void,
    private notify: (message: string) => void) {}

  load(scope: string) {
    if (this.namespace === scope) return;
    this.namespace = scope;
    this.devices = [];
    this.readiness.clear();
    this.history = [];
    this.receipts = [];
    const data = JSON.parse(this.storage.getItem(scope) ?? "{}");
    this.devices = (data.devices ?? []).filter((d: Device) => d && uuid.test(d.id) && typeof d.key === "string" &&
      typeof d.owner === "string" && Number.isSafeInteger(d.revision) && d.rules && actions.every(a => ["deny","ask","allow"].includes(d.rules[a])));
    this.receipts = data.receipts ?? [];
    this.history = data.inbox ?? [];
    this.changed();
  }
  private save() {
    // Never persist remote prompt or transcript content with device grants.
    let budget = 1200000;
    const inbox = this.history.filter(i => i.incoming && i.path && i.files.length)
      .slice(0, 25).map(i => ({ ...i, state: "done", prompt: "", text: "", error: undefined, result: undefined }))
      .filter(i => (budget -= JSON.stringify(i).length) >= 0);
    this.storage.setItem(this.namespace, JSON.stringify({ devices: this.devices, receipts: this.receipts, inbox }));
  }
  device(id: string) { return this.devices.find(d => d.id === id); }
  known = (publicKey: string) => this.devices.some(d => d.key === publicKey && !d.paused);
  paired = (computer: Computer) => {
    if (!this.namespace || this.devices.some(d => d.key === computer.key)) throw Error("Already paired. Revoke access first.");
    const device: Device = { ...computer, id: crypto.randomUUID(), rules: { ...denied }, revision: 1,
      lastSeen: Date.now(), paused: false, inbox: "", project: null, provider: "", edit: false, limit: 100, count: 500 };
    this.devices.unshift(device);
    try { this.save(); } catch (error) { this.devices.shift(); throw error; }
    this.changed();
  };
  private announce(d: Device, link: ComputerLink) {
    if (d.owner) return;
    const { receivePrompt, receiveFiles, sendResponse } = d.rules;
    const chats = receivePrompt === "deny" ? "deny" : !d.inbox ? "inbox" : !d.provider ? "provider" : receivePrompt;
    void this.send(d, link, {
      kind: "readiness", chats, replies: sendResponse, files: d.inbox ? receiveFiles : "deny",
    }).catch(() => { /* Advisory only. The receiver always checks its current grants. */ });
  }
  open = (link: ComputerLink) => {
    const d = this.devices.find(row => row.key === link.key && !row.paused);
    if (!d || this.links.has(d.id)) return link.close();
    this.links.set(d.id, link);
    d.lastSeen = Date.now();
    this.announce(d, link);
    this.save();
    this.changed();
    for (const item of this.history) {
      if (item.incoming || item.peer !== d.id || item.revision !== d.revision) continue;
      if (item.state === "unknown" || item.state === "running") {
        void this.send(d, link, { kind: "resume", id: item.id }).catch(() => {});
      }
    }
  };
  closed = (link: ComputerLink) => {
    for (const [id, active] of this.links) {
      if (active !== link) continue;
      this.links.delete(id);
      this.readiness.delete(id);
      for (const op of this.active.values()) {
        if (op.link === link && !op.item.accepted) this.fail(op, "Disconnected. Reconnect to check the receipt.");
      }
      this.changed();
    }
  };
  update(d: Device, next: Partial<Device>, revoke = false) {
    if (this.device(d.id) !== d) throw Error("Permissions changed. Reopen this computer.");
    if ("owner" in next) throw Error("Pair again to change computer roles.");
    const link = this.links.get(d.id);
    const invalidate = revoke || Object.keys(next).some(k => !["name","paused"].includes(k));
    if (invalidate) {
      d.revision++;
      for (const [id, stream] of this.streams) if (stream.item.peer === d.id) {
        clearTimeout(stream.timer);
        this.streams.delete(id);
      }
      for (const op of this.active.values()) if (op.item.peer === d.id) this.cancel(op.item);
      for (const row of this.history) if (row.peer === d.id && !row.incoming && ["unknown","running"].includes(row.state)) {
        row.state = "cancelled";
        row.error = "Authorization changed.";
      }
    }
    Object.assign(d, next);
    if (revoke) this.devices = this.devices.filter(row => row !== d);
    if (link && (revoke || d.paused)) {
      this.closed(link);
      link.close();
    }
    try { this.save(); }
    catch (e) {
      // If storage is full, old grants must not be restored after a restart.
      this.storage.removeItem(this.namespace);
      d.rules = { ...denied };
      throw e;
    } finally {
      if (link && invalidate && this.links.get(d.id) === link) this.announce(d, link);
      this.changed();
    }
  }

  private current(d: Device, link: ComputerLink, revision: number) {
    return this.device(d.id) === d && d.revision === revision && this.links.get(d.id) === link && !d.paused;
  }
  private async send(d: Device, link: ComputerLink, packet: Packet, valid = () => true) {
    const revision = d.revision;
    const check = () => this.current(d, link, revision) && valid();
    // Share the host's 100 frames/s relay budget with Companion and heartbeats.
    const due = Math.max(Date.now(), this.nextFrame);
    if (due - Date.now() > 2000) throw Error("Connection busy. Retry when transfers finish.");
    this.nextFrame = due + 20;
    if (due > Date.now()) await wait(due - Date.now());
    if (!check()) throw Error("Connection or authorization changed.");
    await link.send(packet, check);
  }
  private start(d: Device, link: ComputerLink, offer: Offer, incoming: boolean, owner: string): Active {
    const item: Item = { peer: d.id, name: d.name, revision: d.revision, id: offer.id, incoming, owner,
      prompt: offer.prompt, files: offer.files, responses: offer.responses, text: "", state: "waiting", seq: 0, progress: 0 };
    const op: Active = { link, item, step: 0, busy: false };
    this.active.set(key(d.id, offer.id), op);
    this.history.unshift(item);
    if (this.history.length > 100) {
      const old = [...this.history].reverse().find(i => !this.active.has(key(i.peer, i.id)) && !["running","unknown"].includes(i.state));
      if (old) {
        this.history.splice(this.history.indexOf(old), 1);
        this.streams.delete(key(old.peer, old.id));
      }
    }
    this.arm(op);
    this.changed();
    return op;
  }
  private live(op: Active) {
    const { peer, id, revision } = op.item;
    const d = this.device(peer);
    return !!d && this.current(d, op.link, revision) && this.active.get(key(peer, id)) === op;
  }
  private arm(op: Active) {
    clearTimeout(op.timer);
    op.timer = setTimeout(() => this.fail(op, "Timed out. Check the other computer."), 120000);
  }
  private release(op: Active) {
    clearTimeout(op.timer);
    const k = key(op.item.peer, op.item.id);
    if (this.active.get(k) !== op) { this.changed(); return; }
    this.active.delete(k);
    if (op.token) void this.native.abort(op.token).catch(e => this.notify(errorText(e)));
    op.resolve?.(!!op.item.accepted);
    this.changed();
  }
  private fail(op: Active, error: string, notify = false) {
    const i = op.item;
    const d = this.device(i.peer);
    if (notify && d && this.links.get(d.id) === op.link) void this.send(d, op.link, { kind: i.incoming ? "denied" : "cancel", id: i.id }).catch(() => {});
    i.error = error;
    i.state = !i.incoming && i.state === "waiting" && op.step < 0 ? "unknown" : "failed";
    this.release(op);
  }
  cancel(i: Item) {
    const op = this.active.get(key(i.peer, i.id));
    if (!op || op.item !== i) return;
    if (i.accepted) {
      i.state = i.state === "queued" ? "cancelled" : "stopping";
      this.release(op);
      const stream = this.streams.get(key(i.peer, i.id));
      if (stream && i.state === "cancelled") this.publish(stream);
    } else this.fail(op, "Cancelled.", true);
  }

  // The composer can submit trusted text directly. Files and ask rules go through review.
  submit(d: Device, owner: string, prompt: string, selection: ComputerSelection | undefined, responses: boolean, selected?: ReadonlySet<number>) {
    const link = this.links.get(d.id);
    if (!link || this.device(d.id) !== d) throw Error("Reconnect this computer first.");
    const indices = selection?.files.flatMap((_, index) => !selected || selected.has(index) ? [index] : []);
    const files = indices?.map(index => selection!.files[index]) ?? [];
    if (required(prompt, files.length, false).some(a => !permits(d, a))) throw Error("Check send permissions in Connect.");
    const offer: Offer = { kind: "offer", id: crypto.randomUUID(), files, prompt,
      responses: !!prompt && responses && permits(d, "receiveResponse") };
    if (!packet(offer)) throw Error("Review the prompt length and selected files.");
    const op = this.start(d, link, offer, false, owner);
    op.token = selection?.token;
    op.indices = indices;
    return new Promise<boolean>(resolve => {
      op.resolve = resolve;
      void this.send(d, link, offer, () => this.live(op)).catch(e => this.fail(op, errorText(e)));
    });
  }

  receive = (link: ComputerLink, value: unknown) => {
    const d = this.devices.find(row => this.links.get(row.id) === link);
    if (!d || !packet(value)) return;
    if (value.kind === "readiness") {
      if (d.owner) {
        this.readiness.set(d.id, value);
        this.changed();
      }
      return;
    }
    const k = key(d.id, value.id);
    const op = this.active.get(k);
    if (value.kind === "offer" || value.kind === "resume") {
      const saved = this.receipts.find(r => r.peer === d.id && r.id === value.id);
      if (saved) {
        const stream = this.streams.get(k);
        const responses = !!stream && saved.responses && d.revision === saved.revision && permits(d, "sendResponse");
        void this.send(d, link, { kind: "receipt", id: value.id, responses }).then(() => {
          if (responses) this.publish(stream!);
        }).catch(() => {});
        return;
      }
      if (op) return;
      if (value.kind === "resume") {
        void this.send(d, link, { kind: "missing", id: value.id }).catch(() => {});
        return;
      }
      const need = required(value.prompt, value.files.length, true);
      const pending = [...this.active.values()].filter(a => a.item.peer === d.id && a.item.incoming);
      if (!d.inbox || (value.prompt && !d.provider) || need.some(a => !permits(d, a)) ||
          value.files.length > d.count || sizeOf(value.files) > d.limit * 1048576 ||
          pending.length >= 4 || pending.some(a => !a.item.accepted)) {
        void this.send(d, link, { kind: "denied", id: value.id }).catch(() => {});
        return;
      }
      const incoming = this.start(d, link, value, true, "");
      incoming.item.responses = !!value.prompt && value.responses && permits(d, "sendResponse");
      if (need.some(a => d.rules[a] === "ask") || (incoming.item.responses && d.rules.sendResponse === "ask")) {
        incoming.item.state = "approval";
        this.notify("Review a request from " + d.name + " in Connect.");
        this.changed();
      } else void this.approve(incoming.item, incoming.item.responses);
      return;
    }
    if (value.kind === "response" || value.kind === "receipt" || value.kind === "missing") {
      const i = this.history.find(row => row.peer === d.id && row.id === value.id && !row.incoming);
      if (!i || i.revision !== d.revision || !["unknown","running","waiting"].includes(i.state)) return;
      if (value.kind === "missing") {
        if (i.state === "unknown") i.error = "No receipt found. Verify with the host before resubmitting.";
      } else if (value.kind === "receipt") {
        if (op && op.step !== -1) return;
        i.accepted = true;
        i.responses = i.responses && value.responses && permits(d, "receiveResponse");
        i.state = i.responses ? "running" : "accepted";
        i.error = undefined;
        if (op) this.release(op);
      } else if (i.accepted && i.responses && permits(d, "receiveResponse") && value.seq > i.seq) {
        i.seq = value.seq;
        i.state = value.status;
        i.text = value.text;
        if (value.status === "failed") i.error = "Agent failed. Check Connect on the Agent computer.";
      }
      this.changed();
      return;
    }
    if (!op || !this.live(op) || op.item.accepted) return;
    if (value.kind === "cancel" && op.item.incoming) return this.fail(op, "Sender cancelled.");
    if (value.kind === "denied" && !op.item.incoming) {
      op.step = 0;
      return this.fail(op, "Declined or unavailable. Check permissions and inbox on both computers.");
    }
    if (op.busy || op.item.state === "approval") return;
    op.busy = true;
    this.arm(op);
    void this.advance(d, op, value).catch(e => {
      if (this.live(op)) this.fail(op, errorText(e), true);
    }).finally(() => { op.busy = false; });
  };

  async approve(item: Item, responses: boolean) {
    const op = this.active.get(key(item.peer,item.id));
    const d = this.device(item.peer);
    if (!d || !op || op.item !== item || !item.incoming || op.busy || op.token || !this.live(op)) return;
    op.busy = true;
    item.responses &&= responses;
    item.state = "receiving";
    this.changed();
    try {
      const token = await this.native.receive(d.inbox, d.id, item.files, d.limit * 1048576, d.count);
      if (!this.live(op)) return void this.native.abort(token);
      op.token = token;
      await this.send(d, op.link, { kind: "ready", id: item.id, step: 0 }, () => this.live(op));
    } catch (e) { if (this.live(op)) this.fail(op, errorText(e), true); }
    finally { op.busy = false; }
  }

  private async advance(d: Device, op: Active, value: Packet) {
    const i = op.item, id = i.id;
    const valid = () => this.live(op);
    if (!i.incoming && value.kind === "ready" && op.step >= 0 && value.step === op.step) {
      let n = op.step;
      for (const [index, file] of i.files.entries()) {
        const count = Math.max(1, Math.ceil(file.size / chunkBytes));
        if (n >= count) { n -= count; continue; }
        const offset = n * chunkBytes;
        i.state = "sending";
        const data = file.size ? await this.native.read(op.token!, op.indices![index], offset) : "";
        if (!valid()) return;
        op.step++;
        await this.send(d, op.link, { kind: "chunk", id, index, offset, data }, valid);
        i.progress += Math.min(chunkBytes, file.size - offset);
        this.changed();
        return;
      }
      op.step = -1;
      i.state = "waiting";
      await this.send(d, op.link, { kind: "finish", id }, valid);
    } else if (i.incoming && value.kind === "chunk" && op.token) {
      const { index, offset, data } = value;
      await this.native.write(op.token, index, offset, data);
      if (!valid()) return;
      i.progress += Math.min(chunkBytes, i.files[index].size - offset);
      await this.send(d, op.link, { kind: "ready", id, step: ++op.step }, valid);
      this.changed();
    } else if (i.incoming && value.kind === "finish" && op.token) {
      const path = await this.native.finish(op.token);
      if (!valid()) return;
      if (i.files.length) i.path = path;
      const receipt: Receipt = { peer: d.id, id, revision: d.revision, responses: i.responses };
      this.receipts.unshift(receipt);
      this.receipts.length = Math.min(this.receipts.length, 4096);
      try { this.save(); } catch (e) { this.receipts.shift(); throw e; }
      i.accepted = true;
      i.state = i.prompt ? "queued" : "done";
      clearTimeout(op.timer);
      const stream = { item: i };
      if (i.responses) this.streams.set(key(d.id,id),stream);
      // Durably claim the submission before dispatch. A lost receipt never replays a turn.
      void this.send(d, op.link, { kind: "receipt", id, responses: i.responses }).catch(() => {});
      if (!i.prompt) { this.notify("Files received from " + d.name + "."); return this.release(op); }
      this.changed();
      const previous = this.jobs.get(d.id) ?? Promise.resolve();
      const run = previous.then(() => this.execute(d, op, stream));
      this.jobs.set(d.id, run);
      await run;
      if (this.jobs.get(d.id) === run) this.jobs.delete(d.id);
    }
  }

  private async execute(d: Device, op: Active, stream: Published) {
    const i = op.item;
    // Once accepted, a disconnect alone does not cancel work. Changing the grant does.
    if (this.device(d.id) !== d || d.revision !== i.revision || i.state !== "queued" ||
        this.active.get(key(d.id, i.id)) !== op || !op.token) return;
    i.state = "running";
    this.changed();
    try {
      i.result = await this.native.run(op.token,d.project,d.provider,d.edit,i.prompt,text => {
        if (d.revision !== i.revision || i.state !== "running") return;
        i.text = text;
        this.changed();
        if (i.responses) this.publish(stream);
      });
      i.state = "done";
    } catch (e) {
      i.error = errorText(e);
      i.state = i.error.includes("cancelled") ? "cancelled" : "failed";
    }
    if (i.responses) this.publish(stream);
    this.release(op);
  }

  // Ordered snapshots allow a reconnect to recover missed text without tool or history replay.
  private publish(stream: Published) {
    if (stream.timer) return;
    const i = stream.item;
    stream.timer = setTimeout(() => {
      stream.timer = undefined;
      const d = this.device(i.peer), link = this.links.get(i.peer);
      const valid = () => !!d && d.revision === i.revision && permits(d, "sendResponse") &&
        this.streams.get(key(i.peer,i.id)) === stream;
      if (!valid() || !d || !link || i.state === "stopping") return;
      const status = i.state === "done" ? "done" : i.state === "running" || i.state === "queued" ? "running" : "failed";
      void this.send(d, link, { kind: "response", id: i.id, seq: ++i.seq, status, text: i.text }, valid).catch(() => {});
    }, 180);
  }
}
