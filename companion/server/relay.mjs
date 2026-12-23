import ws from "next/dist/compiled/ws/index.js";
import {randomUUID} from "node:crypto";
import {registry} from "./auth.mjs";
import {maxFrame,validFrame,version} from "../src/lib/protocol.ts";

export function relay(config) {
  const authenticate=registry(config);
  const hub=new ws.WebSocketServer({noServer:true,maxPayload:maxFrame,perMessageDeflate:false});
  const sessions=new Map();
  function send(socket,payload) {
    if(socket.readyState!==1) return false;
    if(socket.bufferedAmount>maxFrame*2) {socket.terminate();return false;}
    socket.send(JSON.stringify(payload));
    return true;
  }
  // Membership is the subscription. Each mobile subscribes to every desktop in its account.
  function presence(account) {
    const group=[...sessions.values()].filter(p=>p.account===account);
    for(const p of group) send(p.socket,{type:"presence",peers:group.filter(q=>q.role!==p.role)
      .map(({device,session})=>({device,session}))});
  }
  const pulse=setInterval(()=>{
    for(const socket of hub.clients) {
      if(socket.stale) socket.terminate();
      else {socket.stale=true; socket.ping(); send(socket,{type:"heartbeat"});}
    }
  },15000);
  hub.on("close",()=>clearInterval(pulse));
  hub.on("connection",socket=>{
    let peer, count=0, start=Date.now();
    const timeout=setTimeout(()=>socket.terminate(),8000);
    socket.on("pong",()=>{socket.stale=false;});
    socket.on("error",()=>{if(socket.readyState===1)socket.terminate();});
    socket.on("close",()=>{
      clearTimeout(timeout);
      if(peer && sessions.delete(peer.session)) presence(peer.account);
    });
    socket.on("message",(raw,binary)=>{
      if(socket.readyState!==1) return;
      if(Date.now()-start>=1000){start=Date.now();count=0;}
      if(binary || ++count>64) return socket.close(1008);
      let f;
      try {f=JSON.parse(raw.toString());} catch {return socket.close(1007);}
      if(!peer) {
        if(f?.version!==version) return socket.close(4406,"Update Companion");
        const user=f.type==="authenticate" && authenticate(f.token);
        if(!user || f.role!==user.role) return socket.close(4401,"Device authorization failed");
        clearTimeout(timeout);
        for(const old of sessions.values()) if(old.account===user.account && old.device===user.device) {
          sessions.delete(old.session);
          old.socket.close(4409,"Device already connected elsewhere");
        }
        peer={...user,socket,session:randomUUID()};
        sessions.set(peer.session,peer);
        send(socket,{type:"authenticated",version,session:peer.session,device:user.device,role:user.role});
        presence(peer.account);
        return;
      }
      if(!validFrame(f,peer.role) || f.from!==peer.session || !sessions.has(peer.session)) return socket.close(1008);
      const dest=sessions.get(f.to);
      const {type,from,to,id,thread,body}=f;
      if(!dest || dest.account!==peer.account || dest.role===peer.role ||
          !send(dest.socket,{type,from,to,id,thread,body}))
        send(socket,{type:"error",id,message:"Device unavailable"});
    });
  });
  return hub;
}
