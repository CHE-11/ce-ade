import postgres from "postgres";
import {it,expect,vi} from "vitest";
import {execFileSync} from "node:child_process";
import {randomBytes,randomUUID} from "node:crypto";
import {connect} from "../../src/lib/hosted";
import {POST} from "../../src/app/api/v1/sync/route";

it.skipIf(!process.env.SYNC_TEST_DATABASE_URL)("persists encrypted snapshots and targets only the selected desktop",async()=>{
  const account=randomUUID();
  const key=randomBytes(32).toString("hex");
  const env={...process.env,DATABASE_URL:process.env.SYNC_TEST_DATABASE_URL!};
  vi.stubEnv("DATABASE_URL",env.DATABASE_URL);
  function provision(device:string,kind:string,owner=account){
    return execFileSync(process.execPath,["scripts/enroll.mjs",owner,device,kind],{env,encoding:"utf8"}).trim();
  }
  vi.stubGlobal("fetch",(url:string,init:RequestInit)=>POST(new Request(url,init)));
  try {
    const origin="https://example.test";
    const token=provision("office","desktop");
    const office=await connect(origin,token,key);
    const home=await connect(origin,provision("home","desktop"),key);
    const mobile=await connect(origin,provision("phone","mobile"),key);
    const stranger=await connect(origin,provision("phone","mobile",randomUUID()),key);
    const projects={device:"office",thread:randomUUID()};
    const catalog={version:2 as const,access:{create:true,send:true,decide:false},projects:[{id:"p",name:"Confidential",agents:["agent"]}],chats:[],ai:true,seen:1,results:{}};
    await office.publish(projects,{title:"Shared projects",surface:"Projects",messages:[],catalog},"0");
    const first=(await mobile.list()).threads[0];
    expect(first.body).not.toContain("Confidential");
    expect((await mobile.list()).threads[0].catalog).toEqual(catalog);
    const create=await mobile.prepare(projects,{kind:"create",project:"p",agent:"agent",text:"Start"});
    await create();await create();
    const deliver=vi.fn(async()=>true);
    await office.receive(projects,()=>false,deliver);
    await office.receive(projects,()=>false,deliver);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledWith({kind:"create",project:"p",agent:"agent",text:"Start"},create.id);
    for(const surface of ["Agent Chat","AI Chat","Chat Mode"]){
      const address={device:"office",thread:randomUUID()};
      const chat={surface,title:"Private",messages:[{role:"user",text:"Sensitive content"}]};
      await office.publish(address,chat,"0");
      const row=(await mobile.list()).threads.find(t=>t.thread===address.thread)!;
      expect(row.messages).toEqual(chat.messages);
      expect(row.body).not.toContain("Sensitive");
      const send=await mobile.prepare(address,"Continue");
      await send(); await send();
      await expect(home.receive(address,()=>true)).rejects.toThrow("403");
      expect((await mobile.list()).commands.filter(c=>c.thread===address.thread).map(c=>c.status)).toEqual(["queued"]);
      const resumed=await connect(origin,token,key);
      const deliver=vi.fn(()=>true);
      await Promise.all([office.receive(address,deliver),resumed.receive(address,deliver)]);
      expect(deliver).toHaveBeenCalledExactlyOnceWith("Continue");
      expect((await mobile.list()).commands[0].status).toBe("submitted");
    }
    expect((await stranger.list()).threads).toEqual([]);
    const db=postgres(env.DATABASE_URL);
    try {
      const {device,thread}=(await office.list()).threads[0];
      const address={device,thread};
      const claim=async (op:string,params:object={})=>POST(new Request(origin,{
        method:"POST",headers:{Authorization:"Bearer "+token},
        body:JSON.stringify({op,...address,...params})
      }));
      const expire=()=>db`update sync_commands set deadline=now()-interval '1 minute'
        where account=${account} and thread=${thread}`;
      await (await mobile.prepare(address,"Recover"))();
      const stale=await (await claim("claim")).json();
      await expire();
      const deliver=vi.fn(()=>true);
      await office.receive(address,deliver);
      expect(deliver).toHaveBeenCalledExactlyOnceWith("Recover");
      expect((await claim("dispatch",stale)).status).toBe(409);
      await (await mobile.prepare(address,"Maybe submitted"))();
      const interrupted=await (await claim("claim")).json();
      expect((await claim("dispatch",interrupted)).ok).toBe(true);
      await expire();
      await (await mobile.prepare(address,"After review"))();
      await office.receive(address,deliver);
      expect(deliver).toHaveBeenCalledTimes(1);
      const uncertain=(await office.list()).commands.find(c=>c.id===interrupted.id)!;
      expect(uncertain.status).toBe("uncertain");
      await expect(home.resolve(uncertain)).rejects.toThrow("403");
      await office.resolve(uncertain);
      await office.receive(address,deliver);
      expect(deliver).toHaveBeenLastCalledWith("After review");
    } finally {await db.end();}
    const rotated=await connect(origin,provision("office","rotate"),key);
    await expect(office.list()).rejects.toThrow("authorization failed");
    expect((await rotated.list()).threads).toHaveLength(4);
    provision("office","revoke");
    await expect(rotated.list()).rejects.toThrow("authorization failed");
    await expect(office.list()).rejects.toThrow("authorization failed");
  }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();}
},30000);
