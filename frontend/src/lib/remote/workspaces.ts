import type { ComputerLink } from "../../../../companion/src/lib/relay";
import type {
  WorkspaceAction, WorkspaceContext, WorkspaceInfo, WorkspacePackage, WorkspaceStatus, WorkspaceImport,
  WorkspaceReview, ComputerBase, WorkspaceMethod, WorkspaceChange,
} from "../../../../types/git";
import type { Device, Exchange } from "./exchange";
import { uuid, chunkBytes, type WorkspaceFrame } from "./protocol";

type Grant = { revision:number; view:boolean; files:boolean; send:boolean; receive:boolean };
type Pending = { peer:string; link:ComputerLink; revision:number; finish:(value:unknown,issue?:string)=>void };
type Transfer = {id:string; direction:"send"|"bring"; package:WorkspacePackage; offset:number};
export type Linked = {
  id:string; slot:string; peer:string; repo:string; inbox:string; owners:string[]; base:ComputerBase;
  created:number; branch?:string; last?:number; agent?:WorkspaceStatus; local?:WorkspaceStatus;
  transfer?:Transfer; incoming?:{id:string; result:WorkspaceImport}; review?:WorkspaceReview;
  feedback?:{path:string;text:string}[];
  ready:boolean; problem?:string; busy?:boolean; stale?:boolean; pending?:boolean;
};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==="string"&&uuid.test(v);
const integer=(v:unknown):v is number=>Number.isSafeInteger(v)&&Number(v)>=0;
const sha=(v:unknown):v is string=>typeof v==="string"&&/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v);
const name=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=480&&!/[\x00-\x1f]/.test(v);
const validPackage=(p:unknown):p is WorkspacePackage=>object(p)&&Object.keys(p).length===11&&
  [p.remote,p.base,p.head,p.index,p.work,p.hash].every(sha)&&name(p.branch)&&[p.size,p.files,p.commits,p.excluded].every(integer);
const validChange=(v:unknown):v is WorkspaceChange=>object(v)&&name(v.path)&&typeof v.code==="string"&&v.code.length===2&&(v.old==null||name(v.old));
function validStatus(v:unknown):v is WorkspaceStatus{
  return object(v)&&sha(v.revision)&&sha(v.head)&&name(v.branch)&&Array.isArray(v.changes)&&v.changes.every(validChange);
}
function validateReply(a:WorkspaceAction,v:unknown){
  if(!object(v))return false;
  switch(a.op){
    case "info":return sha(v.remote)&&name(v.branch)&&sha(v.head)&&Array.isArray(v.history)&&v.history.length<=256&&v.history.every(sha);
    case "status":return [v.ahead,v.behind].every(n=>n===undefined||typeof n==="string"&&/^\d{1,12}$/.test(n))&&
      (v.origin===undefined||sha(v.origin))&&(v.committed===undefined||Array.isArray(v.committed)&&v.committed.every(name))&&
      (validStatus(v)||(Object.keys(v).length===1&&sha(v.revision)&&v.revision===a.since)||(
      sha(v.revision)&&sha(v.head)&&name(v.branch)&&v.from===a.since&&Array.isArray(v.delta)&&v.delta.every(validChange)&&Array.isArray(v.removed)&&v.removed.every(name)));
    case "preview":return Object.keys(v).length===1&&(v.text===null||typeof v.text==="string"&&v.text.length<=98304);
    case "list":return typeof v.more==="boolean"&&Array.isArray(v.entries)&&v.entries.length<=100&&v.entries.every(e=>object(e)&&name(e.path)&&typeof e.directory==="boolean"&&integer(e.size));
    case "read":return typeof v.data==="string"&&v.data.length<=chunkBytes*4/3;
    case "begin":case "write":return integer(v.offset);
    case "export":return validPackage(v);
    case "import":return sha(v.head)&&name(v.branch);
    default:return false;
  }
}
function grant(d:Device):Grant {
  const view=!!(d.workspaceView&&d.inbox&&!d.paused&&(d.owner||d.project&&d.sync&&!d.remoteUrl&&!d.githubOwners));
  const files=view&&!!d.workspaceFiles&&(d.owner?d.rules.receiveFiles:d.rules.sendFiles)==="allow";
  return {revision:d.revision,view,files,send:view&&!!d.workspaceHandoff&&d.rules.sendFiles==="allow",
    receive:view&&!!d.workspaceHandoff&&d.rules.receiveFiles==="allow"};
}
function permitted(g:Grant,action:WorkspaceAction){
  switch(action.op){
    case "info":case "status":return g.view;
    case "list":case "preview":return g.files;
    case "export":case "read":return g.send;
    case "begin":case "write":case "import":return g.receive;
    default:return false;
  }
}
function request(a:unknown):a is WorkspaceAction{
  if(!object(a))return false;
  switch(a.op){
    case "info":return true;
    case "status":return a.since===undefined||sha(a.since);
    case "list":return (a.path===""||name(a.path))&&integer(a.offset);
    case "preview":return name(a.path)&&typeof a.view==="string"&&["file","diff","all","staged","unstaged"].includes(a.view);
    case "export":return id(a.transfer)&&sha(a.base);
    case "begin":return id(a.transfer)&&validPackage(a.package);
    case "read":return id(a.transfer)&&integer(a.offset);
    case "write":return id(a.transfer)&&integer(a.offset)&&typeof a.data==="string"&&a.data.length<=chunkBytes*4/3;
    case "import":return id(a.transfer);
    default:return false;
  }
}
const error=(e:unknown)=>e instanceof Error?e.message:String(e);
function publicError(e:unknown){
  const s=error(e);
  if(/protected|excluded/i.test(s))return "Protected content. Check exclusions and the commit range on the Agent.";
  if(/shared base|another repository|object format/i.test(s))return "Verify the approved repository and fetch a shared base on both computers.";
  if(/running|busy/i.test(s))return "Workspace busy. Wait for the active job.";
  if(/limit|too many|exceeds/i.test(s))return "Agent transfer limit reached. Review the size and file limits in Connect.";
  if(/submodule|links|LFS/i.test(s))return "Transfer submodules, links and Git LFS objects separately.";
  return "Agent declined this operation. Check the approved project, inbox and workspace access in Connect.";
}

export class Workspaces {
  rows:Linked[]=[];
  grants=new Map<string,Grant>();
  private scope="";
  private calls=new Map<string,Pending>();
  private subscriptions=new Map<Linked,number>();
  private timers=new Map<Linked,ReturnType<typeof setTimeout>>();
  private checking=new Set<Linked>();
  private sending=new Map<string,Promise<void>>();
  private inFlight=new WeakMap<ComputerLink,number>();
  private previous=new WeakMap<Linked,WorkspaceStatus>();
  constructor(private exchange:Exchange, private storage:Pick<Storage,"getItem"|"setItem">,
    private native:(ctx:WorkspaceContext,a:WorkspaceAction)=>Promise<unknown>){}
  load(scope:string){
    for(const peer of this.grants.keys())this.closed(peer);
    for(const t of this.timers.values())clearTimeout(t);
    this.timers.clear();this.subscriptions.clear();this.rows=[];
    this.scope=scope+".workspaces.v1";
    try{
      const rows=JSON.parse(this.storage.getItem(this.scope)??"[]") as Linked[];
      this.rows=rows.filter(r=>r&&id(r.id)&&id(r.slot)&&this.exchange.device(r.peer)&&Array.isArray(r.owners))
        .map(r=>({...r,stale:true,busy:false,pending:false}));
    }catch{/* Preserve the previous session journal independently. */}
  }
  private save(){
    this.storage.setItem(this.scope,JSON.stringify(this.rows.map(({busy,pending,problem,stale,agent,local,...r})=>({
      ...r,agent:agent&&{...agent,changes:agent.changes.slice(0,120)},local:local&&{...local,changes:local.changes.slice(0,120)}
    }))));
    this.exchange.changed();
  }
  closed(peer:string,revoke=false){
    this.grants.delete(peer);
    for(const p of [...this.calls.values()])if(p.peer===peer)p.finish(null,"Connection changed. Resume when the Agent reconnects.");
    for(const row of this.rows)if(row.peer===peer){
      row.stale=true;this.previous.delete(row);
      clearTimeout(this.timers.get(row));this.timers.delete(row);
    }
    if(revoke){
      this.rows=this.rows.filter(r=>r.peer!==peer);
      try{this.save();}catch{/* The device grant journal takes priority over the view cache. */}
    }
  }
  announce(d:Device,link:ComputerLink){
    void this.exchange.workspaceFrame(d,link,crypto.randomUUID(),d.owner?{type:"hello"}:{type:"grant",...grant(d)}).catch(()=>{});
  }
  private current(d:Device,link:ComputerLink,rev:number){
    return this.exchange.links.get(d.id)===link&&this.exchange.device(d.id)===d&&!d.paused&&d.revision===rev&&(d.owner||this.exchange.available);
  }
  available(d:Device){
    const g=this.grants.get(d.id),local=grant(d);
    return {view:local.view&&!!g?.view,files:local.files&&!!g?.files,send:local.send&&!!g?.receive,bring:local.receive&&!!g?.send};
  }
  attached(d:Device,workspace:string){
    return this.rows.find(r=>r.peer===d.id&&r.id===workspace&&r.ready&&r.inbox===d.inbox&&
      (d.owner?this.available(d).view:grant(d).view&&r.repo===d.project));
  }
  selected(peer:string,repo:string,owner:string){
    return this.rows.find(r=>r.peer===peer&&r.repo===repo&&r.owners.includes(owner)&&r.ready);
  }
  select(peer:string,repo:string,owner:string,workspace?:string){
    for(const row of this.rows)if(row.peer===peer&&row.repo===repo){
      row.owners=row.owners.filter(o=>o!==owner);
      if(row.id===workspace&&row.ready)row.owners.push(owner);
    }
    this.save();
  }
  comment(row:Linked,path:string,text:string){
    const notes=(row.feedback??[]).filter(n=>n.path!==path);
    if(text.trim())notes.push({path,text:text.trim()});
    if(notes.length>24||JSON.stringify(notes).length>18000)throw Error("Send the current feedback before adding more notes.");
    row.feedback=notes;this.save();
  }
  private local<T>(row:Linked,action:WorkspaceAction){
    const d=this.exchange.device(row.peer);
    if(!d||!grant(d).view||row.inbox!==d.inbox||(!d.owner&&d.project!==row.repo))throw Error("Workspace access changed. Review Connect settings.");
    return this.native({project:row.repo,slot:row.slot,inbox:d.inbox,peer:d.id,agent:!d.owner,count:d.count,limit:d.limit},action) as Promise<T>;
  }
  private remote<T>(row:Linked,action:WorkspaceAction):Promise<T>{
    const d=this.exchange.device(row.peer),link=this.exchange.links.get(row.peer),g=this.grants.get(row.peer);
    const access=d&&this.available(d);
    if(!d?.owner||!link||!g||!access?.view||!permitted(g,action)||row.inbox!==d.inbox||
      (["list","preview"].includes(action.op)&&!access.files)||
      (["begin","write","import"].includes(action.op)&&!access.send)||
      (["read","export"].includes(action.op)&&!access.bring))throw Error("Reconnect and enable the matching workspace and file permissions on both computers.");
    const key=crypto.randomUUID();
    return new Promise<T>((resolve,reject)=>{
      const timer=setTimeout(()=>finish(null,"Agent timed out. Check the connection and resume."),action.op==="status"?12000:120000);
      const finish=(value:unknown,issue?:string)=>{
        clearTimeout(timer);this.calls.delete(key);
        if(issue||!validateReply(action,value))reject(Error(issue||"Invalid Agent response."));
        else resolve(value as T);
      };
      this.calls.set(key,{peer:d.id,link,revision:d.revision,finish});
      void this.exchange.workspaceFrame(d,link,key,{type:"query",workspace:row.id,revision:g.revision,action}).catch(e=>finish(null,error(e)));
    });
  }
  receive(d:Device,link:ComputerLink,frame:WorkspaceFrame){
    const b=frame.body;
    if(!object(b))return;
    if(d.owner){
      if(b.type==="grant"&&integer(b.revision)&&[b.view,b.files,b.send,b.receive].every(v=>typeof v==="boolean")){
        if(this.grants.get(d.id)?.revision===b.revision)return;
        this.closed(d.id);
        this.grants.set(d.id,b as unknown as Grant);
        for(const row of this.rows)if(row.peer===d.id&&this.subscriptions.has(row))this.refresh(row);
        this.exchange.changed();
      }else if(b.type==="reply"){
        const call=this.calls.get(frame.id);
        if(call?.link===link&&call.peer===d.id&&this.current(d,link,call.revision))call.finish(b.value,typeof b.issue==="string"?b.issue.slice(0,220):undefined);
      }else if(b.type==="changed"){
        const row=this.rows.find(r=>r.peer===d.id&&r.id===b.workspace);
        if(row&&this.subscriptions.has(row))this.refresh(row);
      }
      return;
    }
    if(b.type==="hello"){this.announce(d,link);return;}
    if(b.type!=="query"||!id(b.workspace)||!request(b.action)||b.revision!==d.revision)return;
    const revision=d.revision,workspace=b.workspace,action=b.action;
    const active=this.inFlight.get(link)??0;
    if(active>=12){
      void this.exchange.workspaceFrame(d,link,frame.id,{type:"reply",issue:"Workspace busy. Wait for the current transfer."}).catch(()=>{});
      return;
    }
    this.inFlight.set(link,active+1);
    const done=()=>this.inFlight.set(link,Math.max(0,(this.inFlight.get(link)??1)-1));
    const respond=async()=>{
      if(!this.current(d,link,revision))return;
      let body:unknown;
      try{
        if(!permitted(grant(d),action))throw Error("Access denied.");
        const value=await this.serve(d,workspace,action);
        if(new TextEncoder().encode(JSON.stringify(value)).length>1200000)throw Error("Response exceeds limit.");
        body={type:"reply",value};
      }catch(e){body={type:"reply",issue:publicError(e)};}
      if(this.current(d,link,revision))await this.exchange.workspaceFrame(d,link,frame.id,body);
    };
    // Keep bulk writes in order without delaying status or interactive requests.
    if(["begin","write","import","export"].includes(action.op)){
      const queued=(this.sending.get(d.id)??Promise.resolve()).then(respond).catch(()=>{}).finally(done);
      this.sending.set(d.id,queued);
    }else void respond().catch(()=>{}).finally(done);
  }
  private async serve(d:Device,workspace:string,a:WorkspaceAction){
    let row=this.rows.find(r=>r.peer===d.id&&r.id===workspace);
    if(a.op==="info"){
      return this.native({project:d.project!,inbox:d.inbox,peer:d.id,slot:d.id,agent:true,count:d.count,limit:d.limit},a);
    }
    if(a.op==="begin"&&!row){
      if(this.rows.filter(r=>r.peer===d.id).length>=64)throw Error("Workspace limit.");
      const {remote,branch,head}=a.package;
      row={id:workspace,peer:d.id,slot:crypto.randomUUID(),inbox:d.inbox,repo:d.project!,owners:[],
        base:{remote,branch,head,dirty:false},created:Date.now(),ready:false};
      await this.local(row,a);
      this.rows.unshift(row);this.save();
      return {offset:0};
    }
    if(!row||(!row.ready&&!["begin","write","import"].includes(a.op)))throw Error("Unknown workspace.");
    const value=await this.local(row,a);
    if(a.op==="import"&&object(value)&&name(value.branch)){
      row.ready=true;row.branch=value.branch;this.save();
      return {head:value.head,branch:value.branch};
    }
    if(a.op==="status"&&validStatus(value)){
      const prev=this.previous.get(row);this.previous.set(row,value);
      if(prev&&prev.revision===a.since){
        const before=new Map(prev.changes.map(c=>[c.path,c]));
        const {changes,...meta}=value;
        const delta=changes.filter(c=>JSON.stringify(before.get(c.path))!==JSON.stringify(c));
        for(const c of changes)before.delete(c.path);
        return {...meta,from:a.since,delta,removed:[...before.keys()]};
      }
    }
    return value;
  }
  changed(peer:string,workspace:string){
    const d=this.exchange.device(peer),link=this.exchange.links.get(peer);
    if(d&&link&&!d.owner&&this.attached(d,workspace))void this.exchange.workspaceFrame(d,link,crypto.randomUUID(),{type:"changed",workspace}).catch(()=>{});
  }
  watch(row:Linked){
    this.subscriptions.set(row,(this.subscriptions.get(row)??0)+1);
    if(this.subscriptions.get(row)===1)this.refresh(row);
    return ()=>{
      const n=(this.subscriptions.get(row)??1)-1;
      if(n)this.subscriptions.set(row,n);
      else{this.subscriptions.delete(row);clearTimeout(this.timers.get(row));this.timers.delete(row);}
    };
  }
  refresh(row:Linked){
    if(this.checking.has(row)||!row.ready)return;
    const d=this.exchange.device(row.peer);
    if(!d||!this.available(d).view)return;
    const version=this.grants.get(row.peer),current=()=>version===this.grants.get(row.peer)&&this.rows.includes(row);
    clearTimeout(this.timers.get(row));
    this.checking.add(row);
    const since=row.stale?undefined:row.agent?.revision;
    void Promise.all([
      this.remote<WorkspaceStatus & {delta?:WorkspaceChange[];removed?:string[];from?:string}>(row,{op:"status",since}),
      this.local<WorkspaceStatus>(row,{op:"status",since:row.stale?undefined:row.local?.revision}),
    ]).then(([agent,local])=>{
      if(!current())return;
      if(!row.stale&&agent.revision===since&&local.revision===row.local?.revision)return;
      if(agent.delta&&agent.removed){
        if(!row.agent||agent.from!==row.agent.revision)throw Error("Refreshing the workspace snapshot.");
        const entries=new Map(row.agent.changes.map(c=>[c.path,c]));
        for(const path of agent.removed)entries.delete(path);
        for(const c of agent.delta)entries.set(c.path,c);
        agent.changes=[...entries.values()];delete agent.delta;delete agent.removed;delete agent.from;
      }
      if(agent.changes)row.agent=agent;
      if(local.changes)row.local=local;
      row.stale=false;row.last=Date.now();row.problem=undefined;this.save();
    }).catch(e=>{
      if(current()){row.stale=true;row.problem=error(e);this.exchange.changed();}
    }).finally(()=>{
      this.checking.delete(row);
      if(this.subscriptions.has(row))this.timers.set(row,setTimeout(()=>this.refresh(row),row.stale?3000:650));
    });
  }
  read<T>(row:Linked,a:Extract<WorkspaceAction,{op:"list"|"preview"}>){return this.remote<T>(row,a);}
  async prepare(d:Device,repo:string){
    if(!this.available(d).send)throw Error("Enable workspace handoffs and file sending on the Controller and receiving on the Agent.");
    const row:Linked={id:crypto.randomUUID(),slot:crypto.randomUUID(),peer:d.id,repo,inbox:d.inbox,owners:[],
      base:{remote:"",head:"",branch:"",dirty:false},created:Date.now(),ready:false};
    const [local,agent]=await Promise.all([this.local<WorkspaceInfo>(row,{op:"info"}),this.remote<WorkspaceInfo>(row,{op:"info"})]);
    if(local.remote!==agent.remote||local.format!==agent.format)throw Error("Approve the matching repository on the Agent. For local-only repositories both copies need the same root commit.");
    const base=local.history.find(s=>agent.history.includes(s));
    if(!base)throw Error("No shared commit in the latest 256. Fetch the same branch on both computers.");
    const transfer=crypto.randomUUID();
    const pkg=await this.local<WorkspacePackage>(row,{op:"export",transfer,base});
    if(pkg.remote!==local.remote||pkg.head!==local.head||pkg.branch!==local.branch)throw Error("Checkout changed. Prepare again.");
    row.base={head:pkg.head,branch:pkg.branch,remote:pkg.remote,dirty:false};
    row.transfer={direction:"send",package:pkg,id:transfer,offset:0};
    this.rows.unshift(row);this.save();return row;
  }
  async bring(row:Linked){
    if(!row.ready||row.busy||row.transfer)throw Error("Finish the current transfer first.");
    row.busy=true;this.exchange.changed();
    try{
      const transfer=crypto.randomUUID();
      const pkg=await this.remote<WorkspacePackage>(row,{op:"export",transfer,base:row.base.head});
      if(pkg.remote!==row.base.remote||pkg.base!==row.base.head)throw Error("Agent workspace changed. Refresh first.");
      row.transfer={direction:"bring",package:pkg,id:transfer,offset:0};
      this.save();
    }finally{row.busy=false;this.exchange.changed();}
    await this.resume(row);
  }
  async resume(row:Linked,owner?:string){
    const t=row.transfer,d=this.exchange.device(row.peer);
    if(!d||row.busy||!t)return;
    const revision=d.revision;
    const g=this.grants.get(d.id);
    const current=()=>row.transfer===t&&this.rows.includes(row)&&this.exchange.device(d.id)===d&&d.revision===revision&&this.grants.get(d.id)===g;
    const sending=t.direction==="send",transfer=t.id;
    const invoke=<T>(destination:boolean,action:WorkspaceAction)=>{
      if(!current())throw Error("Access changed. Review permissions before resuming.");
      return destination===sending?this.remote<T>(row,action):this.local<T>(row,action);
    };
    row.busy=true;row.problem=undefined;this.exchange.changed();
    try{
      const {offset}=await invoke<{offset:number}>(true,{op:"begin",transfer,package:t.package});
      if(offset>t.package.size||offset!==t.package.size&&offset%chunkBytes!==0)throw Error("Transfer interrupted within a block. Prepare a fresh handoff.");
      t.offset=offset;
      while(t.offset<t.package.size){
        const offsets=Array.from({length:4},(_,n)=>t.offset+n*chunkBytes).filter(p=>p<t.package.size);
        const chunks=await Promise.all(offsets.map(offset=>invoke<{data:string}>(false,{op:"read",transfer,offset})));
        const write=(chunk:{data:string},n:number)=>invoke<{offset:number}>(true,{op:"write",transfer,data:chunk.data,offset:offsets[n]});
        if(sending)await Promise.all(chunks.map(write));
        else for(const [n,chunk] of chunks.entries())await write(chunk,n);
        t.offset=Math.min(t.package.size,t.offset+offsets.length*chunkBytes);
        this.exchange.changed();
      }
      const result=await invoke<WorkspaceImport>(true,{op:"import",transfer});
      if(!current()||result.head!==t.package.head)throw Error("Check the import receipt before continuing.");
      row.transfer=undefined;
      if(sending){
        row.ready=true;row.branch=result.branch;
        if(owner)this.select(row.peer,row.repo,owner,row.id);
      }else{
        row.incoming={id:transfer,result};row.review=undefined;
      }
      this.save();this.refresh(row);
    }catch(e){row.problem=error(e);this.save();throw e;}
    finally{row.busy=false;this.exchange.changed();}
  }
  async review(row:Linked,method:WorkspaceMethod,commit?:string,paths?:string[]){
    const item=row.incoming;
    if(!item||row.busy)throw Error("Bring back Agent changes first.");
    row.busy=true;this.exchange.changed();
    try{
      const review=await this.local<WorkspaceReview>(row,{op:"review",method,transfer:item.id,commit,paths});
      if(row.incoming===item){row.review=review;this.save();}
    }finally{row.busy=false;this.exchange.changed();}
  }
  inspect(row:Linked,path:string){
    return this.local<import("../../../../types/git").WorkspacePreview>(row,{op:"inspect",transfer:row.incoming!.id,token:row.review!.token,path});
  }
  async resolve(row:Linked,path:string,text:string|null){
    const previous=row.review!;
    const review=await this.local<WorkspaceReview>(row,{op:"resolve",transfer:row.incoming!.id,token:previous.token,path,text});
    if(row.review===previous){row.review=review;this.save();}
  }
  async hunks(row:Linked,path:string,selected:number[]){
    const previous=row.review;
    if(!row.incoming||!previous||row.busy)throw Error("Prepare a review first.");
    row.busy=true;this.exchange.changed();
    try{
      const review=await this.local<WorkspaceReview>(row,{op:"hunks",transfer:row.incoming.id,token:previous.token,path,selected});
      if(row.review===previous){row.review=review;this.save();}
    }finally{row.busy=false;this.exchange.changed();}
  }
  async verify(row:Linked,review:WorkspaceReview,check:string){
    if(!row.incoming||row.busy||row.review!==review||!review.tree)throw Error("Prepare the review first.");
    row.busy=true;this.exchange.changed();
    try{
      const result=await this.local<{passed:boolean}>(row,{op:"verify",transfer:row.incoming.id,token:review.token,check});
      if(!result.passed||row.review!==review)throw Error("Verify the current review before continuing.");
    }finally{row.busy=false;this.exchange.changed();}
  }
  async apply(row:Linked,review:WorkspaceReview){
    if(!row.incoming||row.busy||row.review!==review||!review.tree||review.conflicts.length)throw Error("Review the integration first.");
    row.busy=true;this.exchange.changed();
    try{
      await this.local(row,{op:"apply",transfer:row.incoming.id,token:review.token});
      if(row.review===review){row.review=undefined;row.incoming=undefined;this.save();}
      this.refresh(row);
    }finally{row.busy=false;this.exchange.changed();}
  }
}
