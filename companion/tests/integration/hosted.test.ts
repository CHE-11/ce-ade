import {createServer} from "node:http";
import {randomUUID} from "node:crypto";
import {expect,it,vi} from "vitest";
import {relay} from "../../server/relay.mjs";
import {digest} from "../../server/auth.mjs";
import {connect,type Feed,type Client} from "../../src/lib/hosted";

it("routes encrypted live state, rejects cross-account traffic and never queues offline",async()=>{
  const server=createServer();
  const tokens=["1","2","3","4"].map(x=>x.repeat(64));
  const config=["office","phone","other","home"].map((device,i)=>({
    account:i===2?"other":"personal",device,role:i===1||i===2?"mobile":"desktop",tokenHash:digest(tokens[i])
  }));
  const hub=relay(config);
  const frames:string[]=[];
  hub.on("connection",(socket:WebSocket)=>socket.addEventListener("message",e=>{
    if(!String(e.data).includes("authenticate"))frames.push(String(e.data));
  }));
  server.on("upgrade",(req,socket,head)=>hub.handleUpgrade(req,socket,head,(ws:WebSocket)=>hub.emit("connection",ws)));
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+(server.address() as {port:number}).port;
  const feeds:Feed[]=[],clients:Client[]=[],stops:(()=>void)[]=[];
  const fatal=vi.fn(),command=vi.fn(async()=>true);
  const thread=randomUUID(),address={device:"office",thread};
  async function join(i:number,token=tokens[i]){
    const client=clients[i]=await connect(origin,token,"a".repeat(64),i===0||i===3?"desktop":"mobile");
    stops[i]=client.start({state:f=>{feeds[i]=f;},command,fatal});
  }
  try{
    for(let i=0;i<4;i++)await join(i);
    await vi.waitFor(()=>expect(feeds[1]?.peers).toHaveLength(2));
    expect(feeds[2].peers).toEqual([]);
    const peer=feeds[0].peers[0];
    for(const title of ["private title","private update"]){
      await clients[0].publish(peer,thread,{surface:"Projects",title,messages:[]},title==="private title");
      await vi.waitFor(()=>expect(feeds[1].threads[0]?.title).toBe(title));
    }
    expect(frames.join("")).not.toContain("private");
    const send=await clients[1].prepare(address,"private prompt");
    await send();await send();
    await vi.waitFor(()=>expect(feeds[1].commands[0]?.status).toBe("submitted"));
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith(thread,"private prompt",send.id,expect.any(Function));
    expect(feeds[2].threads).toEqual([]);
    const interrupted=await clients[1].prepare(address,"interrupt");
    command.mockImplementationOnce(async()=>{stops[0]();return true;});
    await interrupted();
    await vi.waitFor(()=>expect(feeds[1].commands[0]?.status).toBe("uncertain"));
    expect(feeds[1].threads).toEqual([]);
    await expect((await clients[1].prepare(address,"offline"))()).rejects.toThrow("offline");
    await join(0);
    await vi.waitFor(()=>expect(feeds[1].peers).toHaveLength(2));
    expect(command).toHaveBeenCalledTimes(2);
    expect(feeds[1].threads).toEqual([]);
    for(const socket of hub.clients)socket.terminate();
    await vi.waitFor(()=>expect(feeds[1].online).toBe(false));
    await vi.waitFor(()=>expect(feeds[1].peers).toHaveLength(2),{timeout:3000});
    expect(command).toHaveBeenCalledTimes(2);
    await join(4,tokens[0]);
    await join(5,"b".repeat(64));
    await vi.waitFor(()=>expect(fatal).toHaveBeenCalledTimes(2));
  }finally{
    stops.forEach(stop=>stop());
    hub.close();
    server.close();
  }
});
