import type {Catalog,Request} from "./catalog";
export type Transcript = {surface:string; title:string; messages:{role:string;text:string}[];catalog?:Catalog;remote?:boolean};
type Address = {device:string;thread:string};
type Wire = Address & {body:string;revision:string};
type Command = Address & {id:string;status:string};
type Snapshot = {me:string;kind:string;threads:Wire[];commands:Command[]};
export type Feed = Omit<Snapshot,"threads"> & {threads:(Wire & Transcript)[]};
const utf = new TextEncoder();
export async function connect(origin:string, token:string, secret:string) {
  const url = new URL(origin);
  if ((url.protocol !== "https:" && url.hostname !== "127.0.0.1") || url.origin !== origin ||
      !/^[a-f0-9]{64}$/.test(secret) || !/^[a-f0-9]{64}$/.test(token) || token === secret)
    throw Error("Use an HTTPS origin and two distinct 64-character hex keys.");
  const key = await crypto.subtle.importKey("raw",Uint8Array.from(secret.match(/../g)!,x=>parseInt(x,16)),
    "AES-GCM",false,["encrypt","decrypt"]);
  async function call<T>(op:string,args:object={}):Promise<T> {
    const res = await fetch(origin+"/api/v1/sync",{method:"POST",credentials:"omit",cache:"no-store",
      redirect:"error",signal:AbortSignal.timeout(15000),
      headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({op,...args})});
    if (!res.ok) throw Error(res.status===401?"Device authorization failed.":"Sync failed ("+res.status+")");
    return res.json();
  }
  function context(a:Address,id?:string) { return utf.encode(JSON.stringify([a.device,a.thread,id ?? "snapshot"])); }
  async function seal(a:Address,value:unknown,id?:string) {
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const bytes=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:context(a,id)},key,utf.encode(JSON.stringify(value))));
    const all=new Uint8Array([...iv,...bytes]);
    let text="";
    for(let i=0;i<all.length;i+=8192) text+=String.fromCharCode(...all.subarray(i,i+8192));
    return btoa(text);
  }
  async function open(a:Address,body:string,id?:string) {
    const bytes=Uint8Array.from(atob(body),x=>x.charCodeAt(0));
    const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:bytes.slice(0,12),additionalData:context(a,id)},key,bytes.slice(12));
    return JSON.parse(new TextDecoder().decode(plain));
  }
  let cache=new Map<string,Feed["threads"][number]>();
  return {
    async list():Promise<Feed> {
      const previous=cache;
      const known=Object.fromEntries(Array.from(previous,([k,t])=>[k,t.revision]));
      const data=await call<Snapshot>("list",previous.size?{known}:{});
      const threads=await Promise.all(data.threads.map(async row=>{
        const old=previous.get(row.device+"/"+row.thread);
        if(old && old.revision===row.revision && !row.body) return old;
        const {surface,title,messages,catalog,remote}=await open(row,row.body);
        return {...row,surface,title,messages,catalog,remote};
      }));
      cache=new Map(threads.map(t=>[t.device+"/"+t.thread,t]));
      return {...data,threads};
    },
    async publish(a:Address,chat:Transcript,revision:string) {
      return call("publish",{device:a.device,thread:a.thread,body:await seal(a,chat),revision});
    },
    async prepare({device,thread}:Address,text:string|Request) {
      const id=crypto.randomUUID();
      const body=await seal({device,thread},text,id);
      return Object.assign(()=>call("enqueue",{device,thread,id,body}),{id});
    },
    resolve({device,thread,id}:Command) {
      return call("resolve",{device,thread,id});
    },
    async receive(a:Address,deliver:(text:string)=>boolean,command?:(request:Request,id:string)=>Promise<boolean>) {
      const row=await call<{id:string;body:string;claim:string}|null>("claim",a);
      if(!row) return;
      const receipt={...a,id:row.id,claim:row.claim};
      await call("dispatch",receipt);
      let status="rejected";
      try {
        const text=await open(a,row.body,row.id);
        if(command && text && typeof text==="object"){
          status="uncertain";
          status=await command(text,row.id)?"submitted":"rejected";
        } else if(typeof text==="string" && text.trim() && text.length<=32000) {
          status="uncertain";
          status=deliver(text)?"submitted":"rejected";
        }
      } finally { await call("ack",{...receipt,status}); }
    }
  };
}
export type Client=Awaited<ReturnType<typeof connect>>;
