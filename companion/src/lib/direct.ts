import type {Feed,MobileClient} from "./hosted";

export async function request(path:string,data:object={}) {
  const response=await fetch("/"+path,{method:"POST",redirect:"error",cache:"no-store",
    headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(10000),body:JSON.stringify(data)});
  if(!response.ok)throw Error("Pairing rejected or expired. Generate a new code in Connect.");
  return response.json();
}

export function directMobile(update:(feed:Feed)=>void,revoked:()=>void,paused?:()=>void) {
  let feed:Feed={kind:"mobile",me:"",online:false,threads:[],peers:[],commands:[]};
  let socket:WebSocket|undefined, stopped=false, attempts=0, generation=0;
  let retry:ReturnType<typeof setTimeout>, watch:ReturnType<typeof setTimeout>;
  const pending=new Map<string,{thread:string;timer:ReturnType<typeof setTimeout>}>();
  function finish(id:string,status:Feed["commands"][number]["status"]){
    const item=pending.get(id);
    if(!item)return;
    clearTimeout(item.timer);
    pending.delete(id);
    feed.commands=[{id,status,device:"Desktop",thread:item.thread},...feed.commands.slice(0,127)];
    update({...feed});
  }
  function reset(){
    generation++;
    clearTimeout(retry);
    clearTimeout(watch);
    socket?.close();
    socket=undefined;
    feed={...feed,online:false,peers:[],threads:[]};
    for(const id of pending.keys())finish(id,"uncertain");
    if(!stopped)update({...feed});
  }
  function lost(){
    reset();
    if(!stopped)retry=setTimeout(dial,Math.min(15000,500*2**attempts++));
  }
  async function dial(){
    if(stopped)return;
    reset();
    const ticket=generation;
    try{
      const session=await request("session");
      if(ticket!==generation)return;
      if(!session.paired){stopped=true;revoked();return;}
      const ws=socket=new WebSocket("wss://"+location.host+"/socket");
      watch=setTimeout(lost,10000);
      ws.onclose=()=>{if(socket===ws)lost();};
      ws.onmessage=event=>{
        if(socket!==ws)return;
        const frame=JSON.parse(event.data);
        if(frame.type==="pause"){stopped=true;reset();update({...feed});paused?.();return;}
        if(frame.type==="ready"){
          clearTimeout(watch);
          attempts=0;
          feed={...feed,me:frame.device,online:true,peers:[{device:"Desktop",session:frame.device}]};
        }else if(frame.type==="ack")finish(frame.id,frame.status);
        else if(frame.type==="snapshot")feed.threads=frame.chat?[{...frame.chat,device:"Desktop",thread:frame.thread}]:[];
        update({...feed});
      };
    }catch{if(ticket===generation)lost();}
  }
  const resume=()=>{if(!document.hidden)void dial();};
  const client:MobileClient={
    async prepare({thread},value){
      const id=crypto.randomUUID(),target=socket;
      let sent=false;
      return Object.assign(async()=>{
        if(sent)return;
        if(!target || socket!==target || !feed.online || !feed.threads.some(t=>t.thread===thread) || target.readyState!==1)
          throw Error("Desktop offline. Reopen the chat.");
        sent=true;
        target.send(JSON.stringify({type:"command",thread,id,value}));
        pending.set(id,{thread,timer:setTimeout(()=>finish(id,"uncertain"),20000)});
      },{id});
    }
  };
  document.addEventListener("visibilitychange",resume);
  window.addEventListener("online",resume);
  void dial();
  return {client,stop(){
    stopped=true;
    document.removeEventListener("visibilitychange",resume);
    window.removeEventListener("online",resume);
    reset();
  }};
}
