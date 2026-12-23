import {Server} from "node:http";
import next from "next";
import {relay} from "./server/relay.mjs";
import {endpoint} from "./src/lib/protocol.ts";

const dev=process.argv.includes("--dev");
const smoke=process.argv.includes("--smoke");
const hostname=dev || smoke?"127.0.0.1":"0.0.0.0";
const port=smoke?0:Number(process.env.PORT || 3000);
const hub=relay(smoke?[]:JSON.parse(process.env.COMPANION_DEVICES || "[]"));
// Next installs its own upgrade listener on the first page request.
// Consume only our endpoint before handing all other events to Node.
class CompanionServer extends Server {
  emit(event,...args) {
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
server.listen(port,hostname,()=>console.log("Companion ready on port",server.address().port));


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
  await response.text();
  console.log("Page and WebSocket authentication ready");
  hub.close();
  server.close();
  await app.close();
}
