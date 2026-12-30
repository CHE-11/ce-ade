import {Server} from "node:http";
import {readFile} from "node:fs/promises";
import next from "next";
import {relay} from "./server/relay.mjs";
import {pairing} from "./server/pairing.mjs";
import {endpoint} from "./src/lib/protocol.ts";

const dev=process.argv.includes("--dev");
// Use the ID from next build so restarting the same release doesn't reload phones.
const build=dev?"":(await readFile(".next/BUILD_ID","utf8")).trim();
process.env.COMPANION_BUILD_ID=build;
const smoke=process.argv.includes("--smoke");
const hostname=dev || smoke?"127.0.0.1":"0.0.0.0";
const port=smoke?0:Number(process.env.PORT || 3000);
const hub=relay(smoke?[]:JSON.parse(process.env.COMPANION_DEVICES || "[]"));
const pairs=pairing(smoke?[]:(process.env.COMPANION_DESKTOP_IDS || "").split(",").map(x=>x.trim()).filter(Boolean));
// Next installs its own upgrade listener on the first page request.
// Consume only our endpoint before handing all other events to Node.
class CompanionServer extends Server {
  emit(event,...args) {
    if(event==="request" && args[0].url==="/healthz"){
      if(build)args[1].setHeader("X-Companion-Build",build);
      args[1].writeHead(200,{"Cache-Control":"no-store","Access-Control-Allow-Origin":"*"}).end("ok");
      return true;
    }
    if(event==="upgrade" && args[0].url==="/api/v3/relay"){
      pairs.handleUpgrade(...args,socket=>pairs.emit("connection",socket,args[0]));
      return true;
    }
    if(event==="upgrade" && args[0].url===endpoint) {
      hub.handleUpgrade(...args,socket=>hub.emit("connection",socket));
      return true;
    }
    return super.emit(event,...args);
  }
}
const server=new CompanionServer();
// Node treats upgrades as GETs until an upgrade listener exists. Next registers
// its listener lazily, but desktops often connect before the first page load.
server.on("upgrade",(_request,socket)=>{
  if(server.listenerCount("upgrade")===1)socket.destroy();
});
const app=next({dev,hostname,port,httpServer:server});
await app.prepare();
server.on("request",app.getRequestHandler());
server.listen(port,hostname,()=>console.log(`Companion ready at http://localhost:${server.address().port}/demo`));


if(smoke){
  const {once}=await import("node:events");
  await once(server,"listening");
  const origin="127.0.0.1:"+server.address().port;
  const socket=new WebSocket("ws://"+origin+endpoint);
  await once(socket,"open");
  socket.send(JSON.stringify({type:"authenticate",version:2,role:"mobile",token:"0".repeat(64)}));
  const [event]=await once(socket,"close");
  if(event.code!==4401)throw Error("Unexpected relay response");
  const response=await fetch("http://"+origin);
  if(!response.ok)throw Error("Page unavailable");
  const html=await response.text();
  if(!dev){
    const health=await fetch("http://"+origin+"/healthz");
    const build=health.headers.get("X-Companion-Build");
    if(!build || !html.includes(`data-build="${build}"`))throw Error("Missing or mismatched Companion build");
    for(const res of [health,response]){
      if(!res.headers.get("Cache-Control")?.includes("no-store"))throw Error("Cacheable Companion entry point");
    }
  }
  console.log("Page and WebSocket authentication ready");
  pairs.close();
  hub.close();
  server.close();
  await app.close();
}
