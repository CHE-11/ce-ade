import {configurationIssue, publicModels, type CatalogPacket} from "./capabilities";
import {appendDelta, ReplayWindow} from "./stream";
import type {ComputerEvent, RemoteDecision, RemoteTurnConfiguration} from "../../../../types/git";
import type { Computer, ComputerLink } from "../../../../companion/src/lib/relay";
import type { ComputerReport, ComputerTask, ComputerResult, ComputerSelection, ExchangeFile, ExchangeNative } from "../../../../types/git";
import { actions, chunkBytes, denied, githubOwner, githubRepository, packet, permits, required, sizeOf, uuid, type Capabilities, type AgentReadiness, type Offer, type Packet, type Rules } from "./protocol";

export type Device = Computer & {
  id: string; revision: number; rules: Rules; lastSeen: number; paused: boolean;
  muted?:boolean; managed?:boolean; inbox: string; project: string | null; provider: "" | "codex" | "claude"; edit: boolean;
  workspaceView?:boolean; workspaceFiles?:boolean; workspaceHandoff?:boolean;
  limit: number; count: number;
  model?:string; activity?: boolean; sync?: boolean; check?: string; additionalChecks?: string[]; reviewer?: string; commit?: boolean; push?: boolean; remoteUrl?: string; githubOwners?: string[];
};
function gitApproved(d: Device) {
  if (!d.sync || !d.inbox) return false;
  if (d.githubOwners === undefined) return !!(d.project || d.remoteUrl);
  return !d.remoteUrl && Array.isArray(d.githubOwners) && d.githubOwners.length > 0
    && d.githubOwners.length <= 64 && d.githubOwners.every(githubOwner);
}

function allowsRepository(d: Device, path?: string) {
  if (!gitApproved(d)) return false;
  if (!d.githubOwners) return path === undefined;
  if (!githubRepository(path)) return false;
  const owner = path.split("/")[0].toLowerCase();
  return d.githubOwners.some(name => name.toLowerCase() === owner);
}

type Receipt = { peer: string; id: string; revision: number; responses: boolean };
export type Item = Receipt & {
  linked?:string; at?: number; returnFor?:string; conversation?: string; workspaceId?: string; task?: ComputerTask; repo?: string;
  changes?:{files:ExchangeFile[];deleted:string[]}; applied?:string[];
  planDraft?: string | null;
  confirmedConfig?: RemoteTurnConfiguration;
  pending?:RemoteDecision[]; alerted?:string[]; config?:RemoteTurnConfiguration; stages?: string[]; model?: string; edit?: boolean; turn?: string; report?: ComputerReport;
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
type Published = { item: Item; previous?:string; replay?:ReplayWindow; timer?: ReturnType<typeof setTimeout> };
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
  if (/timed out|before the timeout/i.test(error)) return "Remote turn timed out. Send a follow-up to continue.";
  if (/size limit/.test(error))return "Reply exceeded the remote limit. Continue in another turn.";
  if (/cancelled/i.test(error)) return "Job cancelled.";
  return "Agent failed. Check Connect on the Agent computer.";
}

export class Exchange {
  workspaces?:import("./workspaces").Workspaces;
  workspaceFrame(d:Device,link:ComputerLink,id:string,body:unknown){
    return this.send(d,link,{kind:"workspace",version:1,id,body});
  }
  devices: Device[] = [];
  onAlert?: (item:Item,decision?:RemoteDecision)=>void;
  private alert(i:Item,decision?:RemoteDecision) {
    const id=decision?.id??"terminal";
    if(i.alerted?.includes(id))return;
    i.alerted=[...(i.alerted??[]).slice(-63),id];
    this.onAlert?.(i,decision);
  }
  private answering = new WeakSet<RemoteDecision>();
  private decisions(i:Item) {
    const d=this.device(i.peer),link=this.links.get(i.peer);
    if(!d || !link || !i.config || d.revision!==i.revision || !i.responses || !permits(d,"sendResponse"))return;
    void this.send(d,link,{kind:"decisions",id:i.id,pending:i.pending??[]}).catch(()=>{});
  }
  private event(i:Item,event:ComputerEvent) {
    if(event.delta)i.text+=event.delta;
    if(event.overflow)i.error="Response exceeded the remote size limit. Continue in another turn.";
    if(event.decision || event.withdraw){
      const next=(i.pending??[]).filter(d=>d.id!==(event.withdraw??event.decision?.id));
      if(event.decision)next.push(event.decision);
      i.pending=next;
      this.decisions(i);
    }
  }
  async decide(i:Item,request:string,choice:"once"|"deny"|"answer",answers:(string|null)[]|null=null) {
    const d=this.device(i.peer),link=this.links.get(i.peer);
    const pending=i.pending?.find(p=>p.id===request);
    if(!d?.owner || !link || i.revision!==d.revision || i.incoming || !pending || !i.accepted || !i.responses ||
        !i.config || !permits(d,"receiveResponse") || !this.history.includes(i) || i.state!=="running" ||
        !!pending.questions!==(choice==="answer") || (answers && answers.length!==pending.questions?.length))
      throw Error("Request unavailable. Reconnect to refresh.");
    const message={kind:"decide",id:i.id,request,choice,answers} as const;
    if(!packet(message))throw Error("Check the answer length and try again.");
    await this.send(d,link,message,()=>i.state==="running" && !!i.pending?.includes(pending));
  }
  async fetchChanges(i:Item){
    const d=this.device(i.peer),link=this.links.get(i.peer);
    if(!d || !link || !d.inbox || !permits(d,"receiveFiles") || i.revision!==d.revision)
      throw Error("Reconnect and choose a file inbox with receive access on the Controller.");
    await this.send(d,link,{kind:"fetchChanges",id:i.id});
  }
  private async returnChanges(d:Device,i:Item){
    if(!i.result || !i.changes?.files.length || d.rules.sendFiles!=="allow")return;
    const root=i.result.workspace;
    const selection=await this.native.prepare(root,i.changes.files.map(f=>root+"/"+f.path));
    if(d.revision!==i.revision || d.paused || !this.links.has(d.id) ||
      selection.files.length!==i.changes.files.length ||
      !selection.files.every(f=>i.changes!.files.some(c=>c.path===f.path && c.hash===f.hash))){
      await this.native.abort(selection.token);
      throw Error("Workspace changed.");
    }
    try {await this.submit(d,"","",selection,false,undefined,undefined,undefined,i.id);}
    catch(e){await this.native.abort(selection.token);throw e;}
  }
  // Global availability is independent of each Controller's disconnect preference.
  available = true;
  private enabled(d: Device) {
    return !d.paused && (!!d.owner || this.available);
  }
  setAvailable(available: boolean) {
    if (this.available === available) return;
    this.available = available;
    if (!available) {
      for (const d of this.devices) {
        if (d.owner) continue;
        for (const item of this.history) {
          if (item.peer !== d.id || !item.incoming || ["failed","done","cancelled"].includes(item.state)) continue;
          this.cancel(item);
          item.state = "cancelled";
          item.pending = [];
          item.error = "Connect disabled.";
        }
        const link = this.links.get(d.id);
        if (link) {
          this.closed(link);
          link.close();
        }
      }
      this.flush();
    }
    try {
      this.save();
    } catch (error) {
      this.available = false;
      // A full journal must not restore enabled grants on restart.
      try {
        this.storage.setItem(this.namespace, JSON.stringify({available:false, devices:this.devices, receipts:this.receipts}));
      } catch { this.storage.removeItem?.(this.namespace); }
      throw error;
    } finally {
      this.changed();
    }
  }
  links = new Map<string, ComputerLink>();
  catalogs = new Map<string,CatalogPacket>();
  private cached = new Map<string,CatalogPacket>();
  catalog(peer:string){return this.catalogs.get(peer)??this.cached.get(peer);}
  private cache(d:Device,catalog:CatalogPacket) {
    this.cached.set(d.id,catalog);
    try{this.storage.setItem(this.namespace+".catalog."+d.id,JSON.stringify(catalog));}catch{/* RAM cache still works */}
  }
  capabilities = new Map<string, Capabilities>();
  private reuseLinks = new WeakSet<ComputerLink>();
  // On the Agent this records opt-in. On the Controller only an extended receipt confirms support.
  private replayLinks = new WeakSet<ComputerLink>();
  private gaps = new WeakMap<Item,{link:ComputerLink;after:number;at:number}>();
  private conversations: Record<string, string> = {};
  private saveTimer?: ReturnType<typeof setTimeout>;
  private protectedJob(i: Item) {
    return this.active.has(key(i.peer, i.id)) ||
      !["done", "accepted", "failed", "cancelled"].includes(i.state) ||
      !!i.planDraft || !!((i.report?.ready || i.changes) && !i.decision) || !!(i.accepted && i.task && i.state === "failed");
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
  // Text can arrive dozens of times per second. Wake only the views displaying
  // this turn, leaving the device list, activity summary and composer alone.
  private textListeners=new WeakMap<Item,Set<()=>void>>();
  private textVersions=new WeakMap<Item,number>();
  private textVersion=0;
  watchText(items:Item[],notify:()=>void) {
    for(const item of items){
      let listeners=this.textListeners.get(item);
      if(!listeners)this.textListeners.set(item,listeners=new Set());
      listeners.add(notify);
    }
    return ()=>{for(const item of items)this.textListeners.get(item)?.delete(notify);};
  }
  textSnapshot(items:Item[]) {
    return items.reduce((version,item)=>Math.max(version,this.textVersions.get(item)??0),0);
  }
  private scheduleSave(){
    if (!this.saveTimer) this.saveTimer = setTimeout(() => this.flush(), 500);
  }
  private textChanged(item:Item){
    this.scheduleSave();
    this.textVersions.set(item,++this.textVersion);
    this.textListeners.get(item)?.forEach(notify=>notify());
  }
  private nativeChanged(item:Item,event:ComputerEvent){
    if(event.delta || event.text!==undefined)this.textChanged(item);
    if(Object.keys(event).some(key=>key!=="text" && key!=="delta"))this.touch();
  }
  touch = () => {
    this.scheduleSave();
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
  private nextFrame = -Infinity;
  constructor(private native: ExchangeNative, private storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, public changed: () => void,
    private notify: (message: string) => void) {}

  load(scope: string) {
    if (this.namespace === scope) return;
    if (this.namespace) this.flush();
    for (const op of this.active.values()) this.cancel(op.item);
    for (const link of this.links.values()) link.close();
    this.links.clear();
    this.streams.clear();
    this.cached.clear();
    this.catalogs.clear();
    this.capabilities.clear();
    this.namespace = scope;
    this.devices = [];
    this.readiness.clear();
    this.history = [];
    this.receipts = [];
    const data = JSON.parse(this.storage.getItem(scope) ?? "{}");
    this.available = data.available !== false;
    this.devices = (data.devices ?? []).filter((d: Device) => d && uuid.test(d.id) && typeof d.key === "string" &&
      typeof d.owner === "string" && Number.isSafeInteger(d.revision) && d.rules && actions.every(a => ["deny","ask","allow"].includes(d.rules[a])));
    for(const d of this.devices)if(d.owner){
      try{
        const value=JSON.parse(this.storage.getItem(scope+".catalog."+d.id)??"null");
        if(packet(value) && value.kind==="catalog")this.cached.set(d.id,value);
      }catch{/* invalid cache is replaced on handshake */}
    }
    this.workspaces?.load(scope);
    this.receipts = data.receipts ?? [];
    this.history = data.inbox ?? [];
    try {
      const journal = JSON.parse(this.storage.getItem(scope + ".sessions") ?? "{}");
      this.conversations = journal.conversations ?? {};
      for (const i of journal.history ?? []) {
        if (!this.device(i.peer) || !uuid.test(i.id)) continue;
        if (i.incoming && i.accepted && i.state==="queued" && !this.receipts.some(r=>r.peer===i.peer && r.id===i.id)) continue;
        if (i.incoming && !this.available && !["done","cancelled","failed"].includes(i.state)) {
          i.state = "cancelled";
          i.error = "Connect disabled.";
          i.pending = [];
        } else if (i.incoming && i.accepted && i.state==="running" && i.workspaceId && i.turn && this.native.resume &&
            this.device(i.peer)?.revision===i.revision) {
          void this.resume(i);
        } else if (!["accepted","done","failed","cancelled"].includes(i.state)) {
          i.state = i.incoming ? "failed" : "unknown";
          i.error = "Interrupted. Check the last operation before retrying.";
        }
        if (i.incoming && i.accepted && i.responses && (i.workspaceId || i.state==="done")) this.streams.set(key(i.peer,i.id), { item:i });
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
    const running=()=>valid() && this.available && item.state==="running";
    try {
      await this.native.resume!(item.turn!,item.workspaceId!,event=>{
        if (event.token) {
          if (!running()) void this.native.abort(event.token).catch(e=>this.notify(errorText(e)));
          else this.recovered.set(k,event.token);
        }
        if (!running()) return;
        this.event(item,event);
        if (event.text!=null) item.text=event.text;
        const stream=this.streams.get(k);
        if (stream) this.publish(stream);
        this.nativeChanged(item,event);
      });
      if (!running()) return;
      if (item.task && item.task.mode!=="code") throw Error("Provider rejoined. Review the workspace before restarting verification.");
      item.state="done";
    } catch(e) {
      if (running()) {
        item.error=errorText(e);
        item.state="failed";
      }
    } finally {
      if (item.state==="stopping") item.state="cancelled";
      item.pending=[];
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
    const required = { available: this.available, devices: this.devices, receipts: this.receipts };
    try { this.storage.setItem(this.namespace, JSON.stringify({ ...required, inbox })); }
    catch { this.storage.setItem(this.namespace, JSON.stringify(required)); }
  }
  device(id: string) { return this.devices.find(d => d.id === id); }
  known = (publicKey: string) => this.devices.some(d => d.key === publicKey && this.enabled(d));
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
    this.workspaces?.announce(d,link);
    const revision = d.revision;
    const advertise = async (caps: Capabilities) => {
      if (caps.sync && d.githubOwners) {
        // Older Controllers recognize only the exact-origin packet. Keep chat available.
        await this.send(d, link, {...caps, sync:false, check:false, commit:false, push:false});
        if (this.current(d,link,revision)) await this.send(d, link, {...caps, github:true});
      } else await this.send(d, link, caps);
    };
    if(d.managed && this.native.access) {
      const allowed=d.rules.receivePrompt==="allow" && d.rules.sendResponse==="allow" && !!d.inbox;
      const providers=allowed ? await Promise.all(["codex","claude"].map(async agent=>{
        const access=await this.native.access!(agent).catch(()=>null);
        if(!access?.available)return null;
        return {agent,edit:access.edit};
      })) : [];
      if(!this.current(d,link,revision))return;
      const available=providers.filter(p=>p!==null);
      const edit=!!d.edit && available.length>0 && available.every(p=>p.edit);
      const sync = allowed && gitApproved(d);
      const check=sync && edit && !!d.check && !!d.project;
      const send=(p:Packet)=>this.send(d,link,p).catch(()=>{});
      // Older Controllers must not accidentally run with unspecified settings.
      await advertise({kind:"capabilities",version:2,provider:"",activity:!!d.activity,edit,sync,check,commit:check&&!!d.commit,push:check&&!!d.commit&&!!d.push}).catch(() => {});
      if(!this.current(d,link,revision))return;
      const catalog:CatalogPacket={kind:"catalog",version:3,revision,edit,limit:d.limit,count:d.count,
        providers:available.map(p=>publicModels(p.agent,[]))};
      this.catalogs.set(d.id,catalog);
      await send(catalog);
      if(!this.current(d,link,revision))return;
      await send({kind:"readiness",chats:!allowed?"deny":available.length?"allow":"provider",replies:d.rules.sendResponse,files:d.rules.receiveFiles});
      if(!this.current(d,link,revision))return;
      await Promise.all(available.map(async ({agent})=>{
        const rows=await this.native.models?.(agent).catch(()=>null);
        const current=this.catalogs.get(d.id);
        if(!rows || !current || !this.current(d,link,revision))return;
        const next={...current,providers:current.providers.map(p=>p.agent===agent?publicModels(agent,rows.models):p)};
        this.catalogs.set(d.id,next);
        await send(next);
      }));
      return;
    }
    const access = d.provider && this.native.access
      ? await this.native.access(d.provider).catch(()=>({available:false, edit:false}))
      : {available:!!d.provider, edit:!!d.provider};
    if (!this.current(d,link,revision)) return;
    const edit = access.available && access.edit && !!d.edit;
    const sync = access.available && gitApproved(d);
    const check = !!(sync && edit && d.check && d.project);
    void advertise({ kind: "capabilities", version: 2, provider:access.available ? d.provider : "",
      edit, activity:!!d.activity, sync, check, commit:check && !!d.commit, push:check && !!d.commit && !!d.push }).catch(() => {});
    const { receivePrompt, receiveFiles, sendResponse } = d.rules;
    const chats = receivePrompt === "deny" ? "deny" : !d.inbox ? "inbox" : !access.available ? "provider" : receivePrompt;
    void this.send(d, link, {
      kind: "readiness", chats, replies: sendResponse, files: d.inbox ? receiveFiles : "deny",
    }).catch(() => { /* Advisory only. The receiver always checks its current grants. */ });
  }
  open = (link: ComputerLink) => {
    const d = this.devices.find(row => row.key === link.key && this.enabled(row));
    if (!d || this.links.has(d.id)) return link.close();
    this.links.set(d.id, link);
    d.lastSeen = Date.now();
    // Send before any resume. An older Agent ignores the extension and returns a plain receipt.
    if(d.owner)void this.send(d,link,{kind:"streamOptions",version:1}).catch(()=>{});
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
      this.workspaces?.closed(id);
      for (const i of this.history) {
        if (i.peer===id && !i.incoming && i.state==="stopping") i.state="unknown";
      }
      this.readiness.delete(id);
      this.catalogs.delete(id);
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
    const invalidate = revoke || Object.keys(next).some(k => !["name","paused","muted"].includes(k));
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
    if(invalidate)this.workspaces?.closed(d.id,revoke);
    if (revoke) {
      this.cached.delete(d.id);
      this.storage.removeItem?.(this.namespace+".catalog."+d.id);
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
      d.workspaceView=d.workspaceFiles=d.workspaceHandoff=false;
      // Fail closed for the changed peer while retaining unrelated pairings.
      try {
        const saved = JSON.parse(this.storage.getItem(this.namespace) ?? "{}");
        const devices = (saved.devices ?? []).filter((row: Device) => row.id !== d.id);
        this.storage.setItem(this.namespace, JSON.stringify({available:this.available, devices, receipts: saved.receipts ?? []}));
      } catch { this.storage.removeItem(this.namespace); }
      throw e;
    } finally {
      if (link && invalidate && this.links.get(d.id) === link) {
        if(d.owner)this.workspaces?.announce(d,link);
        else this.announce(d, link);
      }
      this.changed();
    }
  }

  private current(d: Device, link: ComputerLink, revision: number) {
    return this.device(d.id) === d && d.revision === revision && this.links.get(d.id) === link && this.enabled(d);
  }
  private async send(d: Device, link: ComputerLink, packet: Packet, valid = () => true) {
    const revision = d.revision;
    const check = () => this.current(d, link, revision) && valid();
    // Bank up to five frames while idle for capabilities, readiness and the
    // initial transfer handshake. Sustained traffic still uses 50 frames/s.
    const now = performance.now();
    const slot = Math.max(now - 4 * 20, this.nextFrame);
    const delay = slot - now;
    if (delay > 2000) throw Error("Connection busy. Retry when transfers finish.");
    this.nextFrame = slot + 20;
    if (delay > 0) await wait(delay);
    if (!check()) throw Error("Connection or authorization changed.");
    await link.send(packet, check);
  }
  private start(d: Device, link: ComputerLink, offer: Offer, incoming: boolean, owner: string): Active {
    const item: Item = { peer: d.id, name: d.name, revision: d.revision, id: offer.id, incoming, owner,
      at:Date.now(), linked:offer.workspace, returnFor:offer.returnFor, conversation:offer.conversation, task:offer.task,
      config:offer.config, prompt: offer.prompt, files: offer.files, responses: offer.responses, text: "", state: "waiting", seq: 0, progress: 0 };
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
      i.state = "cancelled";
      i.pending = [];
      this.release(op);
      const stream = this.streams.get(key(i.peer, i.id));
      if (stream) this.publish(stream);
      this.flush();
    } else this.fail(op, "Cancelled.", true);
  }

  // The composer can submit trusted text directly. Files and ask rules go through review.
  submit(d: Device, owner: string, prompt: string, selection: ComputerSelection | undefined, responses: boolean, selected?: ReadonlySet<number>, task?: ComputerTask, repo?: string, returnFor?: string, config?:RemoteTurnConfiguration, workspace?:string) {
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
      if(workspace){
        const linked=this.workspaces?.attached(d,workspace);
        if(!linked||linked.repo!==repo||!linked.owners.includes(owner))throw Error("Choose an available workspace before sending.");
        offer.workspace=workspace;
      }
      const scope = JSON.stringify(workspace?[d.id,owner,workspace]:[d.id,owner,task?.base.remote,task?.base.branch]);
      if (task?.mode === "fresh") delete this.conversations[scope];
      offer.conversation = this.conversations[scope] ??= crypto.randomUUID();
      if (task) {
        const { github, ...base } = task.base;
        if (this.capabilities.get(d.id)?.github) {
          if (!githubRepository(github)) throw Error("Select a repository with a GitHub origin for this Agent.");
          offer.task = task;
        } else {
          // Exact grants compare fingerprints without sharing repository names.
          offer.task = { ...task, base };
        }
      }
    }
    if(workspace&&!offer.workspace)throw Error("Reconnect the Agent before sending to this workspace.");
    const catalog=this.catalogs.get(d.id);
    if(prompt && (config || catalog)) {
      if(!config || !offer.responses || !catalog) throw Error("Select a remote provider and enable replies.");
      const issue=configurationIssue(config,catalog);
      if(issue)throw Error(issue);
      offer.config={...config};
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

  private receipt(link:ComputerLink,id:string,responses:boolean,item?:Item):Packet {
    const config=responses && this.replayLinks.has(link) && item?.config;
    return {kind:"receipt",id,responses,...(config?{config}:{})};
  }

  receive = (link: ComputerLink, value: unknown) => {
    const d = this.devices.find(row => this.links.get(row.id) === link);
    if (!d || !packet(value)) return;
    if(value.kind==="workspace"){this.workspaces?.receive(d,link,value);return;}
    if(value.kind==="catalog"){
      if(d.owner){
        this.catalogs.set(d.id,value);
        this.cache(d,value);
        this.changed();
      }
      return;
    }
    if (value.kind === "streamOptions") {
      if (!d.owner) this.replayLinks.add(link);
      return;
    }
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
    if (value.kind === "replay") {
      const stream=this.streams.get(k);
      if(d.owner || !stream?.item.config || !stream.item.incoming || !stream.item.accepted ||
          !stream.item.responses || stream.item.revision!==d.revision || !permits(d,"sendResponse"))return;
      const i=stream.item;
      const delta=stream.replay?.since(value.after,stream.previous);
      if(i.state==="running" && delta) {
        void this.send(d,link,{kind:"delta",seq:i.seq,after:value.after,id:i.id,delta,
          ...(d.activity && i.stages?{stages:i.stages}:{})},()=>this.streams.get(k)===stream && i.state==="running").catch(()=>{});
      } else {
        // A terminal status or an evicted cursor needs an authoritative snapshot.
        stream.previous=undefined;
        this.publish(stream);
      }
      return;
    }
    if (value.kind === "offer" || value.kind === "resume") {
      const saved = this.receipts.find(r => r.peer === d.id && r.id === value.id);
      if (saved) {
        const stream = this.streams.get(k);
        const responses = !!stream && saved.responses && d.revision === saved.revision && permits(d, "sendResponse");
        void this.send(d, link, this.receipt(link,value.id,responses,stream?.item)).then(() => {
          if (responses) {stream!.previous=undefined; this.publish(stream!);this.decisions(stream!.item);}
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
      if(value.prompt && (d.managed || value.config) && (!d.managed || !value.config ||
        configurationIssue(value.config,this.catalogs.get(d.id)) || d.rules.receivePrompt!=="allow" ||
        d.rules.sendResponse!=="allow" || (value.files.length && d.rules.receiveFiles!=="allow"))) {
        void this.send(d,link,{kind:"denied",id:value.id}).catch(()=>{});
        return;
      }
      const linked=value.workspace&&this.workspaces?.attached(d,value.workspace);
      if(value.workspace&&(!linked||d.owner||value.task&&(
        !["code","check","commit","publish"].includes(value.task.mode)||linked.base.head!==value.task.base.head||
        linked.base.remote!==value.task.base.remote||linked.base.branch!==value.task.base.branch))){
        void this.send(d,link,{kind:"denied",id:value.id}).catch(()=>{});return;
      }
      const forbidden = mode && (invalidRetry || !allowsRepository(d, value.task?.base.github) || !value.responses || !permits(d,"sendResponse") ||
        (["code","check","commit","publish"].includes(mode) && !d.edit) ||
        (["check","commit","publish"].includes(mode) && !(d.check && d.project)) ||
        (["commit","publish"].includes(mode) && !d.commit) || (mode === "publish" && !d.push));
      if ((value.returnFor && !this.history.some(i=>i.id===value.returnFor && i.peer===d.id && !i.incoming && i.conversation)) || forbidden || !d.inbox || (value.prompt && !d.provider && !value.config) || need.some(a => !permits(d, a)) ||
          value.files.length > d.count || sizeOf(value.files) > d.limit * 1048576 ||
          pending.length >= 4 || pending.some(a => !a.item.accepted)) {
        void this.send(d, link, { kind: "denied", id: value.id }).catch(() => {});
        return;
      }
      const incoming = this.start(d, link, value, true, "");
      if (value.conversation) {
        const scope = JSON.stringify([d.id,d.revision,value.config?.provider??d.provider,value.conversation,value.workspace??value.task?.base.remote,value.workspace?undefined:value.task?.base.branch]);
        incoming.item.workspaceId = this.conversations[scope] ??= crypto.randomUUID();
        // An owner grant may target a different repository from the local checks project.
        incoming.item.repo = value.task && d.githubOwners ? undefined : d.project ?? undefined;
      }
      incoming.item.responses = !!value.prompt && value.responses && permits(d, "sendResponse");
      if (need.some(a => d.rules[a] === "ask") || (incoming.item.responses && d.rules.sendResponse === "ask")) {
        incoming.item.state = "approval";
        this.notify("Review a request from " + d.name + " in Connect.");
        this.changed();
      } else void this.approve(incoming.item, incoming.item.responses);
      return;
    }
    if(value.kind==="fetchChanges"){
      const i=this.history.find(i=>i.incoming && i.peer===d.id && i.id===value.id && i.revision===d.revision);
      if(!d.owner && i?.config && i.state==="done" && d.managed)
        void this.returnChanges(d,i).catch(()=>{});
      return;
    }
    if(value.kind==="decisions" || value.kind==="decide"){
      const i=this.history.find(i=>i.id===value.id && i.peer===d.id);
      if(!i?.config || !i.accepted || !i.responses || i.revision!==d.revision || !["running","queued"].includes(i.state))return;
      if(value.kind==="decisions" && !i.incoming && d.owner && permits(d,"receiveResponse")){
        i.pending=value.pending;
        for(const p of i.pending)this.alert(i,p);
        this.touch();
      }else if(value.kind==="decide" && i.incoming && !d.owner && i.workspaceId && i.turn){
        const request=i.pending?.find(p=>p.id===value.request);
        if(!request || !d.managed || !this.native.decide || i.state!=="running" || !permits(d,"sendResponse") ||
            this.answering.has(request) || !!request.questions!==(value.choice==="answer") ||
            (value.answers && value.answers.length!==request.questions?.length))return;
        this.answering.add(request);
        const turn=i.turn;
        const current=()=>i.turn===turn && i.state==="running" && i.revision===d.revision && i.pending?.includes(request);
        void this.native.decide(i.workspaceId,turn,value.request,value.choice,value.answers??undefined).then(()=>{
          // A provider withdrawal or replacement may arrive before the IPC result.
          if(!current())return;
          i.pending=i.pending!.filter(p=>p!==request);
          this.decisions(i);
          this.touch();
        },()=>{
          this.answering.delete(request);
          if(current())this.decisions(i);
        });
      }
      return;
    }
    if(value.kind==="delta"){
      const i=this.history.find(row=>row.peer===d.id && row.id===value.id && !row.incoming);
      if(!i?.config || !i.accepted || !i.responses || !permits(d,"receiveResponse") || d.revision!==i.revision ||
        !["queued","running","stopping"].includes(i.state))return;
      const result=appendDelta(i,value);
      if(result==="gap"){
        const previous=this.gaps.get(i);
        const at=performance.now(),after=i.seq;
        if(previous?.link===link && previous.after===after && at-previous.at<1000)return;
        const gap={link,after,at};
        this.gaps.set(i,gap);
        const message:Packet=this.replayLinks.has(link) && value.after>after
          ? {kind:"replay",id:i.id,after} : {kind:"resume",id:i.id};
        void this.send(d,link,message,()=>i.seq===after).catch(()=>{
          if(this.gaps.get(i)===gap)this.gaps.delete(i);
        });
      }
      if(result==="ok"){
        const stages=value.stages;
        if(stages && (stages.length!==(i.stages?.length??0) || stages.some((s,n)=>s!==i.stages?.[n]))){
          i.stages=stages;
          this.touch();
        }
        this.textChanged(i);
      }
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
        if(value.config){
          if(!i.config || !d.owner || !permits(d,"receiveResponse"))return;
          const expected=i.config;
          const keys=Object.keys(expected) as (keyof RemoteTurnConfiguration)[];
          if(keys.some(key=>expected[key]!==value.config![key])){
            // The Agent already accepted the prompt. Do not expose a retry as a new turn.
            i.accepted=true;
            i.state="failed";
            i.error="Agent confirmed different settings. Check the remote turn before continuing.";
            i.pending=[];
            void this.send(d,link,{kind:"cancel",id:i.id}).catch(()=>{});
            if(op)this.release(op);
            this.alert(i);
            this.flush();
            this.changed();
            return;
          }
          i.confirmedConfig={...value.config};
          this.replayLinks.add(link);
        }
        i.accepted = true;
        i.responses = i.responses && value.responses && permits(d, "receiveResponse");
        if (!i.responses) i.state = "accepted";
        else if (i.state !== "stopping" && i.state !== "queued") i.state = "running";
        i.error = undefined;
        if (op) this.release(op);
      } else if (i.accepted && i.responses && permits(d, "receiveResponse") && value.seq > i.seq) {
        i.seq = value.seq;
        if (value.kind === "progress") {
          if(i.config && value.changes && !i.task && permits(d,"receiveFiles")){
            const deleted=value.changes.deleted.filter(name=>i.files.some(f=>f.path===name));
            if(deleted.length || value.changes.files.length)i.changes={files:value.changes.files,deleted};
          }
          i.stages = value.stages;
          i.model = value.model;
          i.edit = value.edit;
          if (i.task && value.report && (!value.report.ready || (i.task.mode==="publish" && value.status==="done" && /^ce-ade\/task\/[0-9a-f-]{36}$/.test(value.report.branch)))) i.report = value.report;
        }
        if (i.state !== "stopping" || !["running","queued"].includes(value.status)) i.state = value.status;
        i.text = value.text;
        this.textChanged(i);
        if (value.status === "failed") i.error = value.kind==="progress" && value.problem ? value.problem : "Agent failed. Check Connect on the Agent computer.";
        if (["done","failed","cancelled"].includes(i.state)) {
          i.pending=[];
          this.alert(i);
        }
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
      void this.send(d, op.link, this.receipt(op.link,id,i.responses,i)).catch(() => {});
      if (!i.prompt) {
        if (!d.managed && !i.returnFor) this.notify("Files received from " + d.name + ".");
        return this.release(op);
      }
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
      if(i.config && (d.revision!==i.config.capabilityRevision || !d.managed))throw Error("Access changed.");
      if (i.responses && i.conversation) this.publish(stream);
      const previous=this.history.find(row=>row!==i && row.incoming && row.peer===i.peer && row.conversation===i.conversation &&
        row.revision===i.revision && row.config && row.state==="done" && !row.task && row.text);
      const continuation=i.config && !i.task && previous && previous.config?.provider!==i.config.provider
        ? "Previous conversation on another provider (context only):\n"+this.history.filter(row=>row.peer===i.peer && row.incoming &&
          row.revision===i.revision && row.conversation===i.conversation && row.state==="done" && !row.task)
          .slice(0,12).reverse().map(row=>"User: "+row.prompt+"\nAssistant: "+row.text).join("\n").slice(-12000)+"\nNew request:\n" : "";
      const linked=i.linked?this.workspaces?.attached(d,i.linked):undefined;
      if(i.linked&&!linked)throw Error("Workspace access changed.");
      const session = i.workspaceId ? { id:i.workspaceId, ...(linked?{linked:linked.slot}:{}), config:i.config, model:i.config?.model??d.model, workflow:i.task ? {
        ...i.task, project:d.project ?? "", check:d.check, additionalChecks:d.additionalChecks, reviewer:d.reviewer, remoteUrl:d.remoteUrl,
        githubOwners:d.githubOwners,
      } : undefined } : undefined;
      const result = await this.native.run(op.token,i.config && !linked ? null : d.project,i.config?.provider??d.provider,i.config ? i.config.permissionMode==="edit-project-ask" : d.edit,continuation+i.prompt,event => {
        if (d.revision !== i.revision || i.state !== "running") return;
        this.event(i,event);
        if (event.text !== undefined) i.text = event.text;
        if (event.turn) {i.turn = event.turn;this.flush();}
        if (event.model) i.model = event.model;
        if (event.edit !== undefined) i.edit = event.edit;
        if (event.stage) i.stages = [...(i.stages ?? []),event.stage].slice(-48);
        this.nativeChanged(i,event);
        if (i.responses) this.publish(stream);
      }, session);
      if (this.active.get(key(i.peer,i.id)) !== op) return;
      i.result = result;
      i.report = i.result.report;
      if(!i.linked && i.config && !i.task && d.rules.sendFiles==="allow" && i.config.permissionMode==="edit-project-ask"){
        const files=i.result.changed.filter(f=>!f.path.startsWith("Incoming/"));
        const deleted=(i.result.deleted??[]).filter(path=>i.files.some(f=>f.path===path));
        if(files.length || deleted.length)i.changes={files,deleted};
      }
      i.state = i.error?"failed":"done";
      if (!d.managed && i.task) this.notify(d.name+" · "+(i.report?.ready ? "Ready for review" : "Workflow completed"));
    } catch (e) {
      if (this.active.get(key(i.peer,i.id)) !== op) return;
      i.error ||= errorText(e);
      i.state = /cancelled/i.test(i.error) || String(i.state)==="stopping" ? "cancelled" : "failed";
      if (!d.managed && i.state==="failed") this.notify("Job from "+d.name+" failed. Review in Connect.");
    }
    i.pending=[];
    if(i.linked)this.workspaces?.changed(i.peer,i.linked);
    if (i.responses) this.publish(stream);
    this.flush();
    this.release(op);
  }

  // Ordered snapshots allow a reconnect to recover missed text without tool or history replay.
  private publish(stream: Published) {
    const i = stream.item;
    const urgent=i.state!=="running" || !!i.text && !stream.previous;
    if(stream.timer && i.state==="running" && stream.previous===undefined && i.text)return;
    if(stream.timer && !urgent)return;
    clearTimeout(stream.timer);
    stream.timer = setTimeout(() => {
      stream.timer = undefined;
      const d = this.device(i.peer), link = this.links.get(i.peer);
      const valid = () => !!d && d.revision === i.revision && permits(d, "sendResponse") &&
        this.streams.get(key(i.peer,i.id)) === stream;
      if (!valid() || !d || !link || i.state === "stopping") return;
      const status = i.state === "done" ? "done" : i.state === "running" || i.state === "queued" ? "running" : "failed";
      // A restart may restore an older journal than the last delivered snapshot.
      // Advance monotonically even when multiple events share one clock tick.
      const after=i.seq;
      i.seq = Math.max(Date.now(), i.seq + 1);
      if(i.config && i.state==="running" && stream.previous!==undefined &&
        i.text.startsWith(stream.previous) && i.text.length>stream.previous.length) {
        (stream.replay??=new ReplayWindow()).remember(after,stream.previous.length);
        const delta=i.text.slice(stream.previous.length);
        stream.previous=i.text;
        void this.send(d,link,{kind:"delta",seq:i.seq,after,id:i.id,delta,...(d.activity && i.stages?{stages:i.stages}:{})},valid).catch(()=>{stream.previous=undefined;});
        return;
      }
      stream.previous=i.text;
      stream.replay=undefined;
      if (i.conversation) {
        void this.send(d,link,{ kind:"progress", id:i.id, seq:i.seq, changes:i.state==="done"?i.changes:undefined,
          status:i.state === "cancelled" ? "cancelled" : i.state === "queued" ? "queued" : status,
          problem:status==="failed" ? safeProblem(i.error) : undefined,
          text:i.text, stages:d.activity ? i.stages ?? [] : [], model:i.model, edit:i.edit, report:i.report },valid).catch(() => {});
        this.touch();
        return;
      }
      void this.send(d, link, { kind: "response", id: i.id, seq: i.seq, status, text: i.text }, valid).catch(() => {});
    }, urgent ? 0 : i.config ? 32 : 180);
  }
}
