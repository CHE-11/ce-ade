import {createServer} from "node:http";
import {expect,it} from "vitest";
import {relay} from "../../server/relay.mjs";
import {digest,registry} from "../../server/auth.mjs";

it("fails closed on malformed frames, revoked tokens, role mismatch and version skew",async()=>{
  const token="e".repeat(64);
  const config=[{account:"private",device:"phone",role:"mobile",tokenHash:digest(token)}];
  expect(registry([])(token)).toBeFalsy();
  expect(()=>registry([...config,...config])).toThrow();
  const hub=relay(config);
  const server=createServer();
  server.on("upgrade",(req,socket,head)=>hub.handleUpgrade(req,socket,head,(ws:WebSocket)=>hub.emit("connection",ws)));
  await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
  const url="ws://127.0.0.1:"+(server.address() as {port:number}).port+"/api/v2/relay";
  async function closeCode(frame:string){
    const ws=new WebSocket(url);
    return new Promise<number>(resolve=>{
      ws.onopen=()=>ws.send(frame);
      ws.onclose=e=>resolve(e.code);
    });
  }
  try{
    expect(await closeCode("{")).toBe(1007);
    expect(await closeCode(JSON.stringify({type:"authenticate",version:1}))).toBe(4406);
    expect(await closeCode(JSON.stringify({type:"authenticate",version:2,token,role:"desktop"}))).toBe(4401);
    expect(await closeCode("X".repeat(2100001))).toBe(1009);
  }finally{hub.close();server.close();}
});
