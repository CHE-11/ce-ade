import { WebSocketServer } from "ws";
import {createHash,createPublicKey,randomUUID,verify} from "node:crypto";
import {validFrame,maxFrame} from "./protocol.mjs";

// FIPS 204 ML-DSA-65 SubjectPublicKeyInfo header. The wire carries the raw key.
const mlDsa65 = Buffer.from("308207b2300b0609608648016503040312038207a100", "hex");
const handshakeLimit = 16_384;
// Sockets that have not proven anything get their own, smaller share of the relay.
export const limits = {
  clients: 256, pending: 96, perAddress: 32, connectionsPerMinute: 120,
  // A peer must finish the automatic handshake quickly. Only then may a person take time to compare codes.
  handshake: 30_000, comparison: 300_000, pushesPerMinute: 120,
};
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

// Attempts per key and minute. A full table forgets its oldest entry instead of refusing everyone.
function limiter(allowance, size = 4096) {
  const entries = new Map();
  function entry(key) {
    let rate = entries.get(key);
    if (!rate || rate.until < Date.now()) {
      entries.delete(key);
      if (entries.size >= size) entries.delete(entries.keys().next().value);
      entries.set(key, rate = { until: Date.now() + 60000, left: allowance });
    }
    return rate;
  }
  return {
    allowed: key => entry(key).left > 0,
    take: key => --entry(key).left >= 0,
    sweep() { for (const [key, rate] of entries) if (rate.until < Date.now()) entries.delete(key); },
  };
}

export function pairing(owners) {
  const hub=new WebSocketServer({noServer:true,maxPayload:maxFrame,perMessageDeflate:false});
  const desktops=new Map(), invitations=new Map(), open=new Map();
  const connections=limiter(limits.connectionsPerMinute), codes=limiter(10), joins=limiter(30),
    unknownHosts=limiter(12), failedHosts=limiter(12);
  const send=(s,f)=>{
    if(s.bufferedAmount>2*maxFrame)return s.terminate();
    if(s.readyState===1)s.send(JSON.stringify(f));
  };
  // A peer that never answers the close handshake still gives its slot back.
  function shut(s,code){
    s.close(code);
    setTimeout(()=>s.terminate(),5000).unref();
  }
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
      for(const p of s.phones.values())shut(p,4000);
    }
    if(s.host?.phones.delete(s.sid))send(s.host,{type:"leave",sid:s.sid});
  }
  const timer=setInterval(()=>{
    for(const s of hub.clients){
      if(s.offer?.expires<=Date.now())cancel(s);
      if(s.host&&!s.allowed&&Date.now()-s.created>(s.finished?limits.comparison:limits.handshake)){shut(s,4403);continue;}
      if(!s.alive||(!s.owner&&!s.host&&Date.now()-s.created>10000))s.terminate();
      else {s.alive=false;s.ping();send(s,{type:"heartbeat"});}
    }
    for(const rates of [connections,codes,joins,unknownHosts,failedHosts])rates.sweep();
  },10000);
  timer.unref();
  hub.on("close",()=>clearInterval(timer));
  hub.on("connection",(s,req,ip=req.socket.remoteAddress??"")=>{
    let pending=0;
    for(const c of hub.clients)if(!c.owner&&!c.allowed)pending++;
    if(hub.clients.size>limits.clients||pending>limits.pending||(open.get(ip)??0)>=limits.perAddress||!connections.take(ip))
      return s.terminate();
    open.set(ip,(open.get(ip)??0)+1);
    s.alive=true;s.created=Date.now();s.sid=randomUUID();
    s.on("pong",()=>{s.alive=true;});
    s.on("close",()=>{
      const left=open.get(ip)-1;
      if(left>0)open.set(ip,left);else open.delete(ip);
      remove(s);
    });
    s.on("error",()=>s.terminate());
    send(s,{type:"challenge",sid:s.sid});
    let pushes=0,pushBudget=limits.pushesPerMinute,pushStart=Date.now();
    let budget=100,bytes=8*maxFrame,start=Date.now();
    s.on("message",(raw,binary)=>{
      if(s.readyState!==1)return;
      if(Date.now()-start>=1000){budget=100;bytes=8*maxFrame;start=Date.now();}
      if(binary||--budget<0||(bytes-=raw.length)<0||(!s.owner&&!s.allowed&&raw.length>handshakeLimit))return shut(s,1008);
      try{
        const f=JSON.parse(raw.toString());
        if(!s.owner&&!s.host){
          if(typeof f.key!=="string"||!/^B[A-Za-z0-9+/]{86}=$/.test(f.key))return shut(s,4401);
          s.key=f.key;
          if(f.type==="register"){
            const id=signingId(f);
            if(!owners.includes(id))return shut(s,unknownHosts.take(ip)?4401:1008);
            // Computer IDs are public. Limit failed signatures before spending time on verification.
            const attempt=ip+" "+id;
            if(!failedHosts.allowed(attempt))return shut(s,1008);
            let valid=false;
            try{valid=registered(f,s.sid,id);}catch{/* A malformed key fails like a bad signature. */}
            if(!valid){failedHosts.take(attempt);return shut(s,4401);}
            if(desktops.has(id))return shut(s,4409);
            desktops.set(id,s);s.owner=id;s.phones=new Map();
            return send(s,{type:"registered"});
          }
          if(f.type!=="join")return shut(s,4401);
          let host=desktops.get(f.owner);
          if(f.code){
            if(!codes.take(ip))return shut(s,1008);
            host=invitations.get(f.code);
            if(!host||host.offer.expires<=Date.now())return shut(s,4403);
          }else if(!joins.take(ip))return shut(s,1008);
          if(!host||host.readyState!==1||host.phones.size>=24)return shut(s,4004);
          // Each code works once. A full computer keeps its invitation.
          if(f.code)cancel(host);
          host.phones.set(s.sid,s);s.host=host;
          send(host,{type:"join",sid:s.sid,key:s.key,code:f.code||""});
          return send(s,{type:"host",sid:host.sid,key:host.key,owner:host.owner});
        }
        if(s.owner && f.type==="push"){
          if(Date.now()-pushStart>=60000){pushBudget=limits.pushesPerMinute;pushStart=Date.now();}
          if(pushes>=24||--pushBudget<0)return;
          pushes++;
          void forwardPush(f).then(status=>{
            if(!status || status>=300)send(s,{type:"push-error",status});
          }).catch(()=>send(s,{type:"push-error"})).finally(()=>pushes--);
          return;
        }
        if(s.owner&&f.type==="cancel")return cancel(s);
        if(s.owner&&f.type==="invite"){
          cancel(s);
          // The token is echoed for the desktop's bookkeeping. Only the code finds an invitation.
          if(!/^\d{9}$/.test(f.code)||typeof f.token!=="string"||!/^[a-f0-9-]{36}$/.test(f.token)
            ||invitations.has(f.code))return send(s,{type:"collision"});
          s.offer={keys:[f.code],expires:Date.now()+300000};
          invitations.set(f.code,s);
          return send(s,{type:"offered",token:f.token});
        }
        const target=s.owner?s.phones.get(f.to):s.host;
        // A desktop may still address a phone that just left. A waiting phone has no such excuse.
        if(!target||target.sid!==f.to)return s.owner||s.allowed?undefined:shut(s,1008);
        if(s.owner&&f.type==="pause")return shut(target,4408);
        if(s.owner&&f.type==="deny")return shut(target,4403);
        if(f.from!==s.sid)return shut(s,1008);
        const peer=s.owner?target:s;
        if(peer.allowed){
          if(!validFrame(f,s.owner?"desktop":"mobile"))return shut(s,1008);
        }else{
          if(raw.length>handshakeLimit||typeof f.body!=="string")return shut(s,1008);
          if(s.owner&&f.type==="proof"&&!peer.proof)peer.proof=true;
          else if(!s.owner&&f.type==="hello"&&peer.proof&&!peer.hello)peer.hello=true;
          else if(!s.owner&&f.type==="finish"&&peer.hello&&!peer.finished)peer.finished=true;
          else if(s.owner&&f.type==="proof"&&peer.finished&&!peer.revealed)peer.revealed=true;
          else if(s.owner&&f.type==="allow"&&peer.finished)peer.allowed=true;
          else return shut(s,1008);
        }
        // Pass on only the routing envelope and the ciphertext.
        send(target,{type:f.type,from:f.from,to:f.to,thread:f.thread,id:f.id,body:f.body});
      }catch{shut(s,4401);}
    });
  });
  return hub;
}
