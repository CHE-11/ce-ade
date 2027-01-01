import { WebSocketServer } from "ws";
import {createHash,createPublicKey,randomUUID,verify} from "node:crypto";
import {validFrame,maxFrame} from "./protocol.mjs";

// FIPS 204 ML-DSA-65 SubjectPublicKeyInfo header. The wire carries the raw key.
const mlDsa65 = Buffer.from("308207b2300b0609608648016503040312038207a100", "hex");
const handshakeLimit = 16_384;
function signingId(f) {
  if (typeof f.publicKey !== "string" || typeof f.pq !== "string" ||
      f.publicKey.length !== 124 || f.pq.length !== 2604) return;
  return createHash("sha256").update("ce-ade-v5:id:" + f.publicKey + ":" + f.pq).digest("hex");
}

function registered(f, sid, id) {
  const der = Buffer.from(f.publicKey, "base64"), raw = Buffer.from(f.pq, "base64");
  if (der.length !== 91 || raw.length !== 1952 || raw.toString("base64") !== f.pq ||
      der.toString("base64") !== f.publicKey || typeof f.signature !== "string" || typeof f.pqSignature !== "string") return false;
  const ec = createPublicKey({ key: der, format: "der", type: "spki" });
  if (ec.asymmetricKeyDetails?.namedCurve !== "prime256v1") return false;
  const message = Buffer.from("ce-ade-v5:register:" + sid + ":" + id + ":" + f.key);
  if (!verify("sha256", message, { key: ec, dsaEncoding: "ieee-p1363" }, Buffer.from(f.signature, "base64"))) return false;
  const pq = createPublicKey({ key: Buffer.concat([mlDsa65, raw]), format: "der", type: "spki" });
  return verify(null, message, pq, Buffer.from(f.pqSignature, "base64"));
}

// Only registered desktops can submit encrypted Web Push records. Never follow
// redirects or let a subscription turn the relay into a general HTTP proxy.
export async function forwardPush({endpoint,authorization,body}) {
  if(typeof endpoint!=="string" || endpoint.length>4096 ||
    typeof authorization!=="string" || !/^vapid t=[\w.-]{1,1500}, k=B[\w-]{86}$/.test(authorization) ||
    typeof body!=="string" || !/^[\w-]{1,512}$/.test(body))return;
  const url=new URL(endpoint);
  if(url.protocol!=="https:" || url.port || url.username || url.password ||
    !["fcm.googleapis.com","updates.push.services.mozilla.com","web.push.apple.com"].includes(url.hostname)
    && !/^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname))return;
  const response=await fetch(url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
    headers:{authorization,"Content-Encoding":"aes128gcm","Content-Type":"application/octet-stream",TTL:"300"},
    body:Buffer.from(body,"base64url")});
  await response.body?.cancel();
  return response.status;
}

export function pairing(owners) {
  const hub=new WebSocketServer({noServer:true,maxPayload:maxFrame,perMessageDeflate:false});
  const desktops=new Map(), invitations=new Map(), attempts=new Map();
  const send=(s,f)=>{
    if(s.bufferedAmount>2*maxFrame)return s.terminate();
    if(s.readyState===1)s.send(JSON.stringify(f));
  };
  function cancel(s){
    if(s.offer)for(const id of s.offer.keys)invitations.delete(id);
    s.offer=null;
  }
  function remove(s){
    if(s.ended)return;
    s.ended=true;
    cancel(s);
    if(desktops.get(s.owner)===s){
      desktops.delete(s.owner);
      for(const p of s.phones.values())p.close(4000);
    }
    if(s.host?.phones.delete(s.sid))send(s.host,{type:"leave",sid:s.sid});
  }
  const timer=setInterval(()=>{
    for(const s of hub.clients){
      if(s.offer?.expires<=Date.now())cancel(s);
      if(s.host&&!s.allowed&&Date.now()-s.created>300000){s.close(4403);continue;}
      if(!s.alive||(!s.owner&&!s.host&&Date.now()-s.created>10000))s.terminate();
      else {s.alive=false;s.ping();send(s,{type:"heartbeat"});}
    }
    for(const [ip,r] of attempts)if(r.until<Date.now())attempts.delete(ip);
  },10000);
  timer.unref();
  hub.on("close",()=>clearInterval(timer));
  hub.on("connection",(s,req,ip=req.socket.remoteAddress)=>{
    if(hub.clients.size>256)return s.terminate();
    s.alive=true;s.created=Date.now();s.sid=randomUUID();
    s.on("pong",()=>{s.alive=true;});
    s.on("close",()=>remove(s));
    s.on("error",()=>s.terminate());
    send(s,{type:"challenge",sid:s.sid});
    let pushes=0;
    let budget=100,bytes=8*maxFrame,start=Date.now();
    s.on("message",(raw,binary)=>{
      if(s.readyState!==1)return;
      if(Date.now()-start>=1000){budget=100;bytes=8*maxFrame;start=Date.now();}
      if(binary||--budget<0||(bytes-=raw.length)<0||(!s.owner&&!s.allowed&&raw.length>handshakeLimit))return s.close(1008);
      try{
        const f=JSON.parse(raw.toString());
        if(!s.owner&&!s.host){
          if(typeof f.key!=="string"||!/^B[A-Za-z0-9+/]{86}=$/.test(f.key))return s.close(4401);
          s.key=f.key;
          if(f.type==="register"){
            const id=signingId(f);
            if(!owners.includes(id)){
              const source="host:"+ip;
              let rate=attempts.get(source);
              if(!rate||rate.until<Date.now()){
                if(attempts.size>=2048)return s.close(1008);
                attempts.set(source,rate={until:Date.now()+60000,left:12});
              }
              if(--rate.left<0)return s.close(1008);
              return s.close(4401);
            }
            if(!registered(f,s.sid,id))return s.close(4401);
            if(desktops.has(id))return s.close(4409);
            desktops.set(id,s);s.owner=id;s.phones=new Map();
            return send(s,{type:"registered"});
          }
          if(f.type!=="join")return s.close(4401);
          let host=desktops.get(f.owner);
          if(f.code){
            let rate=attempts.get(ip);
            if(!rate||rate.until<Date.now()){
              if(attempts.size>=2048)return s.close(1008);
              attempts.set(ip,rate={until:Date.now()+60000,left:10});
            }
            if(--rate.left<0)return s.close(1008);
            host=invitations.get(f.code);
            if(!host||host.offer.expires<=Date.now())return s.close(4403);
            cancel(host);
          }
          if(!host||host.readyState!==1||host.phones.size>=24)return s.close(4004);
          host.phones.set(s.sid,s);s.host=host;
          send(host,{type:"join",sid:s.sid,key:s.key,code:f.code||""});
          return send(s,{type:"host",sid:host.sid,key:host.key,owner:host.owner});
        }
        if(s.owner && f.type==="push"){
          if(pushes>=24)return;
          pushes++;
          void forwardPush(f).then(status=>{
            if(!status || status>=300)send(s,{type:"push-error",status});
          }).catch(()=>send(s,{type:"push-error"})).finally(()=>pushes--);
          return;
        }
        if(s.owner&&f.type==="cancel")return cancel(s);
        if(s.owner&&f.type==="invite"){
          cancel(s);
          if(!/^\d{9}$/.test(f.code)||typeof f.token!=="string"||!/^[a-f0-9-]{36}$/.test(f.token)
            ||invitations.has(f.code)||invitations.has(f.token))return send(s,{type:"collision"});
          s.offer={keys:[f.code,f.token],expires:Date.now()+300000};
          for(const id of s.offer.keys)invitations.set(id,s);
          return send(s,{type:"offered",token:f.token});
        }
        const target=s.owner?s.phones.get(f.to):s.host;
        if(!target||target.sid!==f.to)return;
        if(s.owner&&f.type==="pause")return target.close(4408);
        if(s.owner&&f.type==="deny")return target.close(4403);
        if(f.from!==s.sid)return s.close(1008);
        const peer=s.owner?target:s;
        if(peer.allowed){
          if(!validFrame(f,s.owner?"desktop":"mobile"))return s.close(1008);
        }else{
          if(raw.length>handshakeLimit||typeof f.body!=="string")return s.close(1008);
          if(s.owner&&f.type==="proof"&&!peer.proof)peer.proof=true;
          else if(!s.owner&&f.type==="hello"&&peer.proof&&!peer.hello)peer.hello=true;
          else if(!s.owner&&f.type==="finish"&&peer.hello&&!peer.finished)peer.finished=true;
          else if(s.owner&&f.type==="proof"&&peer.finished&&!peer.revealed)peer.revealed=true;
          else if(s.owner&&f.type==="allow"&&peer.finished)peer.allowed=true;
          else return s.close(1008);
        }
        send(target,f);
      }catch{s.close(4401);}
    });
  });
  return hub;
}
