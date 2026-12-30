import type { Computer, ComputerLink } from "../../../../companion/src/lib/relay";
import type { ComputerReport, ComputerTask, ComputerResult, ComputerSelection, ExchangeFile, ExchangeNative } from "../../../../types/git";
import { actions, chunkBytes, denied, packet, permits, required, sizeOf, uuid, type Capabilities, type AgentReadiness, type Offer, type Packet, type Rules } from "./protocol";

export type Device = Computer & {
  id: string; revision: number; rules: Rules; lastSeen: number; paused: boolean;
  inbox: string; project: string | null; provider: "" | "codex" | "claude"; edit: boolean;
  limit: number; count: number;
  model?:string; activity?: boolean; sync?: boolean; check?: string; additionalChecks?: string[]; reviewer?: string; commit?: boolean; push?: boolean; remoteUrl?: string;
};
type Receipt = { peer: string; id: string; revision: number; responses: boolean };
export type Item = Receipt & {
  at?: number; returnFor?:string; conversation?: string; workspaceId?: string; task?: ComputerTask; repo?: string;
  stages?: string[]; model?: string; edit?: boolean; turn?: string; report?: ComputerReport;
  decision?: "merged" | "keep" | "rejected" | "changes";
  name: string; incoming: boolean; owner: string; prompt: string; files: ExchangeFile[];
  state: "approval" | "waiting" | "sending" | "receiving" | "accepted" | "queued" | "running" |
    "done" | "failed" | "unknown" | "cancelled" | "stopping";
  reused?: number[]; progress: number; text: string; seq: number; error?: string;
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

// Never forward arbitrary Git, provider or filesystem error messages to the peer.
function safeProblem(error="") {
  if (/synchronize the Controller/.test(error)) return "Commit and push the Controller branch before coding.";
  if (/origin and branch|ownership changed|verify.*origin/i.test(error)) return "Check the approved origin and branch on the Agent.";
  if (/fresh clone|fast-forward|diverg|local changes|checkout changed/i.test(error)) return "Checkout cannot fast-forward. Create a fresh clone to preserve it.";
  if (/two repairs/i.test(error)) return "Checks or review still blocked publication after two repairs. Review the retained changes on the Agent.";
  if (/approved check|standalone check/i.test(error)) return "Approve the current verification task on the Agent.";
  if (/sign-in|Git connection/.test(error)) return "Verify Git authentication and branch access on the Agent.";
  if (/completed coding checkpoint/i.test(error)) return "Check the retained workspace on the Agent and send a follow-up to continue.";
  if (/task branch changed/i.test(error)) return "Review the task branch history on the Agent before retrying.";
  if (/check the task branch/i.test(error)) return "Check Git access to the task branch on the Agent.";
  if (/approved provider|access mode|agent permissions/i.test(error)) return "Enable the selected provider in Agent settings and check its access mode.";
  if (/enable workspace editing/i.test(error)) return "Enable workspace editing on the Agent.";
  if (/clone this repository/i.test(error)) return "Clone on Agent first.";
  if (/no changes to publish/i.test(error)) return "No changes to publish.";
  if (/cancelled/i.test(error)) return "Job cancelled.";
  return "Agent failed. Check Connect on the Agent computer.";
}

export class Exchange {
  devices: Device[] = [];
  links = new Map<string, ComputerLink>();
  capabilities = new Map<string, Capabilities>();
  private reuseLinks = new WeakSet<ComputerLink>();
  private conversations: Record<string, string> = {};
  private saveTimer?: ReturnType<typeof setTimeout>;
  private protectedJob(i: Item) {
    return this.active.has(key(i.peer, i.id)) ||
      !["done", "accepted", "failed", "cancelled"].includes(i.state) ||
      !!(i.report?.ready && !i.decision) || !!(i.accepted && i.task && i.state === "failed");
  }
  private flush() {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.namespace) return false;
    // Keep the newest message and all unfinished work even if one large reply
    // uses the entire journal budget. Discard completed history first.
    const rows = this.history.filter(i => i.prompt);
    const pinned = rows.filter((i, n) => n === 0 || this.protectedJob(i));
    const keep = new Set(pinned);
    let remaining = 1_500_000 - JSON.stringify(pinned).length;
    const optional: Item[] = [];
    for (const row of rows) {
      if (keep.has(row)) continue;
      const cost = JSON.stringify(row).length + 1;
      if (cost <= remaining && keep.size < 250) {
        remaining -= cost;
        optional.push(row);
        keep.add(row);
      }
    }
    for (;;) {
      try {
        this.storage.setItem(this.namespace + ".sessions", JSON.stringify({
          conversations: this.conversations, history: rows.filter(i => keep.has(i)),
        }));
        return true;
      } catch {
        if (!optional.length) break;
        for (const row of optional.splice(Math.floor(optional.length / 2))) keep.delete(row);
      }
    }
    this.notify("Cannot save connected jobs. Free storage and keep this window open.");
    return false;
  }
  touch = () => {
    if (!this.saveTimer) this.saveTimer = setTimeout(() => this.flush(), 500);
    this.changed();
  };
  readiness = new Map<string, AgentReadiness>();
  history: Item[] = [];
  private receipts: Receipt[] = [];
  private active = new Map<string, Active>();
  private streams = new Map<string, Published>();
  private recovered = new Map<string, string>();
  private jobs = new Map<string, Promise<void>>();
  private namespace = "";
  private nextFrame = 0;
  constructor(private native: ExchangeNative, private storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, public changed: () => void,
    private notify: (message: string) => void) {}

  load(scope: string) {
    if (this.namespace === scope) return;
    if (this.namespace) this.flush();
    for (const op of this.active.values()) this.cancel(op.item);
    for (const link of this.links.values()) link.close();
    this.links.clear();
    this.streams.clear();
    this.capabilities.clear();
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
    try {
      const journal = JSON.parse(this.storage.getItem(scope + ".sessions") ?? "{}");
      this.conversations = journal.conversations ?? {};
      for (const i of journal.history ?? []) {
        if (!this.device(i.peer) || !uuid.test(i.id)) continue;
        if (i.incoming && i.accepted && i.state==="queued" && !this.receipts.some(r=>r.peer===i.peer && r.id===i.id)) continue;
        if (i.incoming && i.accepted && i.state==="running" && i.workspaceId && i.turn && this.native.resume &&
            this.device(i.peer)?.revision===i.revision) {
          void this.resume(i);
        } else if (!["accepted","done","failed","cancelled"].includes(i.state)) {
          i.state = i.incoming ? "failed" : "unknown";
          i.error = "Interrupted. Check the last operation before retrying.";
        }
        if (i.incoming && i.accepted && i.responses) this.streams.set(key(i.peer,i.id), { item:i });
        this.history = this.history.filter(row => row.peer !== i.peer || row.id !== i.id);
        this.history.push(i);
      }
      this.history.sort((a,b) => (b.at ?? 0) - (a.at ?? 0));
    } catch { this.notify("Could not restore remote history."); }
    this.changed();
  }
  private async resume(item:Item) {
    const k=key(item.peer,item.id);
    const scope=this.namespace;
    const valid=()=>scope===this.namespace && this.device(item.peer)?.revision===item.revision;
    try {
      await this.native.resume!(item.turn!,item.workspaceId!,event=>{
        if (event.token) {
          if (!valid() || item.state==="stopping") void this.native.abort(event.token);
          else this.recovered.set(k,event.token);
        }
        if (!valid()) return;
        if (event.text!=null) item.text=event.text;
        const stream=this.streams.get(k);
        if (stream) this.publish(stream);
        this.touch();
      });
      if (item.task && item.task.mode!=="code") throw Error("Provider rejoined. Review the workspace before restarting verification.");
      item.state="done";
    } catch(e) {
      item.error=errorText(e);
      item.state=item.state==="stopping" ? "cancelled" : "failed";
    } finally {
      this.recovered.delete(k);
      const stream=this.streams.get(k);
      if (valid() && stream) this.publish(stream);
      if (valid()) this.touch();
    }
  }
  private save() {
    // Never persist remote prompt or transcript content with device grants.
    let budget = 1200000;
    const inbox = this.history.filter(i => i.incoming && i.path && i.files.length)
      .slice(0, 25).map(i => ({ ...i, state: "done", prompt: "", text: "", error: undefined, result: undefined }))
      .filter(i => (budget -= JSON.stringify(i).length) >= 0);
    const required = { devices: this.devices, receipts: this.receipts };
    try { this.storage.setItem(this.namespace, JSON.stringify({ ...required, inbox })); }
    catch { this.storage.setItem(this.namespace, JSON.stringify(required)); }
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
  private async announce(d: Device, link: ComputerLink) {
    if (d.owner) return;
    const revision = d.revision;
    const access = d.provider && this.native.access
      ? await this.native.access(d.provider).catch(()=>({available:false, edit:false}))
      : {available:!!d.provider, edit:!!d.provider};
    if (!this.current(d,link,revision)) return;
    const edit = access.available && access.edit && !!d.edit;
    const sync = !!(access.available && d.sync && d.inbox && (d.project || d.remoteUrl));
    const check = !!(sync && edit && d.check && d.project);
    void this.send(d, link, { kind: "capabilities", version: 2, provider:access.available ? d.provider : "",
      edit, activity:!!d.activity, sync, check, commit:check && !!d.commit, push:check && !!d.commit && !!d.push }).catch(() => {});
    const { receivePrompt, receiveFiles, sendResponse } = d.rules;
    const chats = receivePrompt === "deny" ? "deny" : !d.inbox ? "inbox" : !access.available ? "provider" : receivePrompt;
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
      if (["unknown","running","queued","stopping"].includes(item.state)) {
        void this.send(d, link, { kind: "resume", id: item.id }).catch(() => {});
      }
    }
  };
  closed = (link: ComputerLink) => {
    for (const [id, active] of this.links) {
      if (active !== link) continue;
      this.links.delete(id);
      for (const i of this.history) {
        if (i.peer===id && !i.incoming && i.state==="stopping") i.state="unknown";
      }
      this.readiness.delete(id);
      this.capabilities.delete(id);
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
      for (const item of this.history) if (item.peer===d.id && this.recovered.has(key(d.id,item.id))) this.cancel(item);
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
    if (revoke) {
      this.devices = this.devices.filter(row => row !== d);
      this.history = this.history.filter(row => row.peer !== d.id);
      for (const scope of Object.keys(this.conversations)) if (scope.startsWith('["'+d.id+'",')) delete this.conversations[scope];
      this.flush();
    }
    if (link && (revoke || d.paused)) {
      this.closed(link);
      link.close();
    }
    try { this.save(); }
    catch (e) {
      // If storage is full, old grants must not be restored after a restart.
      d.rules = { ...denied };
      // Fail closed for the changed peer while retaining unrelated pairings.
      try {
        const saved = JSON.parse(this.storage.getItem(this.namespace) ?? "{}");
        const devices = (saved.devices ?? []).filter((row: Device) => row.id !== d.id);
        this.storage.setItem(this.namespace, JSON.stringify({devices, receipts: saved.receipts ?? []}));
      } catch { this.storage.removeItem(this.namespace); }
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
      at:Date.now(), returnFor:offer.returnFor, conversation:offer.conversation, task:offer.task,
      prompt: offer.prompt, files: offer.files, responses: offer.responses, text: "", state: "waiting", seq: 0, progress: 0 };
    const op: Active = { link, item, step: 0, busy: false };
    this.active.set(key(d.id, offer.id), op);
    this.history.unshift(item);
    if (this.history.length > 250) {
      const old = [...this.history].reverse().find(i => !this.protectedJob(i));
      if (old) {
        this.history.splice(this.history.indexOf(old), 1);
        this.streams.delete(key(old.peer, old.id));
      }
    }
    this.arm(op);
    this.touch();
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
    this.touch();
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
    const token=this.recovered.get(key(i.peer,i.id));
    if (token) {
      i.state="stopping";
      void this.native.abort(token).catch(e=>this.notify(errorText(e)));
      this.touch();
      return;
    }
    const op = this.active.get(key(i.peer, i.id));
    if (!i.incoming && i.conversation && i.accepted && ["queued","running"].includes(i.state)) {
      const d = this.device(i.peer), link = this.links.get(i.peer);
      if (!d || !link || i.revision !== d.revision) return;
      i.state = "stopping";
      this.touch();
      void this.send(d,link,{kind:"cancel",id:i.id}).catch(() => {
        if (i.state === "stopping") { i.state = "unknown"; this.touch(); }
      });
      return;
    }
    if (!op || op.item !== i) return;
    if (i.accepted) {
      i.state = i.state === "queued" ? "cancelled" : "stopping";
      this.release(op);
      const stream = this.streams.get(key(i.peer, i.id));
      if (stream && i.state === "cancelled") this.publish(stream);
    } else this.fail(op, "Cancelled.", true);
  }

  // The composer can submit trusted text directly. Files and ask rules go through review.
  submit(d: Device, owner: string, prompt: string, selection: ComputerSelection | undefined, responses: boolean, selected?: ReadonlySet<number>, task?: ComputerTask, repo?: string, returnFor?: string) {
    const link = this.links.get(d.id);
    if (!link || this.device(d.id) !== d) throw Error("Reconnect this computer first.");
    const indices = selection?.files.flatMap((_, index) => !selected || selected.has(index) ? [index] : []);
    const files = indices?.map(index => selection!.files[index]) ?? [];
    if (required(prompt, files.length, false).some(a => !permits(d, a))) throw Error("Check send permissions in Connect.");
    const offer: Offer = { kind: "offer", id: crypto.randomUUID(), files, prompt,
      responses: !!prompt && responses && permits(d, "receiveResponse") };
    if (returnFor) offer.returnFor = returnFor;
    if (task && (!owner || !offer.responses || !this.capabilities.has(d.id))) throw Error("Workflow requires an updated Agent and replies.");
    if (owner && prompt && this.capabilities.has(d.id)) {
      const scope = JSON.stringify([d.id,owner,task?.base.remote,task?.base.branch]);
      if (task?.mode === "fresh") delete this.conversations[scope];
      offer.conversation = this.conversations[scope] ??= crypto.randomUUID();
      if (task) offer.task = task;
    }
    if (!packet(offer)) throw Error("Review the prompt length and selected files.");
    const op = this.start(d, link, offer, false, owner);
    op.item.repo = repo;
    if (prompt && !this.flush()) {
      this.fail(op, "Could not save the conversation. Free storage and retry.");
      throw Error(op.item.error);
    }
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
    if (value.kind === "reuseFiles") {
      if (!d.owner) this.reuseLinks.add(link);
      return;
    }
    if (value.kind === "capabilities") {
      if (d.owner) void this.send(d,link,{kind:"reuseFiles"}).catch(()=>{});
      if (d.owner) { this.capabilities.set(d.id, value); this.changed(); }
      return;
    }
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
      const mode = value.task?.mode;
      const retry=value.task?.retry;
      const previous=retry ? this.history.find(i=>i.peer===d.id && i.conversation===value.conversation && i.incoming && i.accepted) : undefined;
      const invalidRetry=retry && (!previous || previous.id!==retry || previous.revision!==d.revision ||
        previous.state!=="failed" || previous.prompt!==value.prompt || previous.task?.mode!==mode || !previous.task ||
        previous.task.base.head!==value.task?.base.head || previous.task.base.remote!==value.task?.base.remote ||
        previous.task.base.branch!==value.task?.base.branch || value.files.length>0);
      const forbidden = mode && (invalidRetry || !d.sync || !(d.project || d.remoteUrl) || !value.responses || !permits(d,"sendResponse") ||
        (["code","check","commit","publish"].includes(mode) && !d.edit) ||
        (["check","commit","publish"].includes(mode) && !(d.check && d.project)) ||
        (["commit","publish"].includes(mode) && !d.commit) || (mode === "publish" && !d.push));
      if ((value.returnFor && !this.history.some(i=>i.id===value.returnFor && i.peer===d.id && !i.incoming && i.conversation)) || forbidden || !d.inbox || (value.prompt && !d.provider) || need.some(a => !permits(d, a)) ||
          value.files.length > d.count || sizeOf(value.files) > d.limit * 1048576 ||
          pending.length >= 4 || pending.some(a => !a.item.accepted)) {
        void this.send(d, link, { kind: "denied", id: value.id }).catch(() => {});
        return;
      }
      const incoming = this.start(d, link, value, true, "");
      if (value.conversation) {
        const scope = JSON.stringify([d.id,d.revision,d.provider,value.conversation,value.task?.base.remote,value.task?.base.branch]);
        incoming.item.workspaceId = this.conversations[scope] ??= crypto.randomUUID();
        incoming.item.repo = d.project ?? undefined;
      }
      incoming.item.responses = !!value.prompt && value.responses && permits(d, "sendResponse");
      if (need.some(a => d.rules[a] === "ask") || (incoming.item.responses && d.rules.sendResponse === "ask")) {
        incoming.item.state = "approval";
        this.notify("Review a request from " + d.name + " in Connect.");
        this.changed();
      } else void this.approve(incoming.item, incoming.item.responses);
      return;
    }
    if (value.kind === "progress" || value.kind === "response" || value.kind === "receipt" || value.kind === "missing") {
      const i = this.history.find(row => row.peer === d.id && row.id === value.id && !row.incoming);
      if (!i || i.revision !== d.revision || !["unknown","running","waiting","stopping","queued"].includes(i.state)) return;
      if (value.kind === "missing") {
        if (i.state === "unknown") {
          i.state = "failed";
          i.error = "No receipt found. Verify with the Agent before retrying.";
        }
      } else if (value.kind === "receipt") {
        if (op && op.step !== -1) return;
        i.accepted = true;
        i.responses = i.responses && value.responses && permits(d, "receiveResponse");
        if (!i.responses) i.state = "accepted";
        else if (i.state !== "stopping" && i.state !== "queued") i.state = "running";
        i.error = undefined;
        if (op) this.release(op);
      } else if (i.accepted && i.responses && permits(d, "receiveResponse") && value.seq > i.seq) {
        i.seq = value.seq;
        if (value.kind === "progress") {
          i.stages = value.stages;
          i.model = value.model;
          i.edit = value.edit;
          if (i.task && value.report && (!value.report.ready || (i.task.mode==="publish" && value.status==="done" && /^ce-ade\/task\/[0-9a-f-]{36}$/.test(value.report.branch)))) i.report = value.report;
        }
        if (i.state !== "stopping" || !["running","queued"].includes(value.status)) i.state = value.status;
        i.text = value.text;
        if (["done","failed","cancelled"].includes(i.state)) this.notify(d.name + (i.report?.ready ? " · Ready for review" : " · " + i.state));
        if (value.status === "failed") i.error = value.kind==="progress" && value.problem ? value.problem : "Agent failed. Check Connect on the Agent computer.";
      }
      this.touch();
      return;
    }
    if (value.kind==="cancel" && this.recovered.has(k)) {
      const item=this.history.find(i=>i.incoming && i.peer===d.id && i.id===value.id && i.revision===d.revision);
      if (item) this.cancel(item);
      return;
    }
    if (value.kind === "cancel" && op?.item.incoming && op.item.accepted && op.item.conversation &&
        op.item.revision === d.revision) return this.cancel(op.item);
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
    if (item.task && !responses) return;
    if (!d || !op || op.item !== item || !item.incoming || op.busy || op.token || !this.live(op)) return;
    op.busy = true;
    item.responses &&= responses;
    item.state = "receiving";
    this.changed();
    try {
      const token = await this.native.receive(d.inbox, d.id, item.files, d.limit * 1048576, d.count);
      if (!this.live(op)) return void this.native.abort(token);
      op.token = token;
      if (item.workspaceId && item.files.length && this.native.reuse && this.reuseLinks.has(op.link)) {
        const prior = this.history.find(i => i !== item && i.peer === item.peer && i.incoming &&
          i.accepted && i.workspaceId === item.workspaceId && i.revision === item.revision && i.path);
        if (prior?.path) {
          item.reused = await this.native.reuse(token, prior.path);
          if (!this.live(op)) return;
          item.progress = item.reused.reduce((sum, index) => sum + item.files[index].size, 0);
        }
      }
      await this.send(d, op.link, { kind: "ready", id: item.id, step: 0,
        ...(item.reused?.length ? { reused: item.reused } : {}) }, () => this.live(op));
    } catch (e) { if (this.live(op)) this.fail(op, errorText(e), true); }
    finally { op.busy = false; }
  }

  private async advance(d: Device, op: Active, value: Packet) {
    const i = op.item, id = i.id;
    const valid = () => this.live(op);
    if (!i.incoming && value.kind === "ready" && op.step >= 0 && value.step === op.step) {
      if (value.reused) {
        if (!i.conversation || value.reused.some(index => !i.files[index])) throw Error("Invalid reuse acknowledgement.");
        i.reused = value.reused;
        i.progress = i.reused.reduce((sum, index) => sum + i.files[index].size, 0);
      }
      let n = op.step;
      const reused = new Set(i.reused);
      for (const [index, file] of i.files.entries()) {
        if (reused.has(index)) continue;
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
      const priorReceipts = this.receipts;
      i.accepted = true;
      i.state = i.prompt ? "queued" : "done";
      try {
        // Persist the workspace binding before sending a receipt or executing work.
        if (i.prompt && !this.flush()) throw Error("Cannot save the incoming job.");
        this.receipts = [receipt, ...priorReceipts.slice(0, 4095)];
        this.save();
      } catch (error) {
        this.receipts = priorReceipts;
        i.accepted = false;
        i.state = "failed";
        this.flush();
        throw error;
      }
      clearTimeout(op.timer);
      const stream = { item: i };
      if (i.responses) {
        this.streams.set(key(d.id,id),stream);
        if (i.conversation) this.publish(stream);
      }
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
      if (i.responses && i.conversation) this.publish(stream);
      const session = i.workspaceId ? { id:i.workspaceId, model:d.model, workflow:i.task ? {
        ...i.task, project:d.project ?? "", check:d.check, additionalChecks:d.additionalChecks, reviewer:d.reviewer, remoteUrl:d.remoteUrl,
      } : undefined } : undefined;
      i.result = await this.native.run(op.token,d.project,d.provider,d.edit,i.prompt,event => {
        if (d.revision !== i.revision || i.state !== "running") return;
        if (event.text !== undefined) i.text = event.text;
        if (event.turn) {i.turn = event.turn;this.flush();}
        if (event.model) i.model = event.model;
        if (event.edit !== undefined) i.edit = event.edit;
        if (event.stage) i.stages = [...(i.stages ?? []),event.stage].slice(-48);
        this.touch();
        if (i.responses) this.publish(stream);
      }, session);
      i.report = i.result.report;
      i.state = "done";
      if (i.task) this.notify(d.name+" · "+(i.report?.ready ? "Ready for review" : "Workflow completed"));
    } catch (e) {
      i.error = errorText(e);
      i.state = /cancelled/i.test(i.error) || String(i.state)==="stopping" ? "cancelled" : "failed";
      if (i.state==="failed") this.notify("Job from "+d.name+" failed. Review in Connect.");
    }
    if (i.responses) this.publish(stream);
    this.flush();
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
      // A restart may restore an older journal than the last delivered snapshot.
      // Advance monotonically even when multiple events share one clock tick.
      i.seq = Math.max(Date.now(), i.seq + 1);
      if (i.conversation) {
        void this.send(d,link,{ kind:"progress", id:i.id, seq:i.seq,
          status:i.state === "cancelled" ? "cancelled" : i.state === "queued" ? "queued" : status,
          problem:status==="failed" ? safeProblem(i.error) : undefined,
          text:i.text, stages:d.activity ? i.stages ?? [] : [], model:i.model, edit:i.edit, report:i.report },valid).catch(() => {});
        this.touch();
        return;
      }
      void this.send(d, link, { kind: "response", id: i.id, seq: i.seq, status, text: i.text }, valid).catch(() => {});
    }, 180);
  }
}
