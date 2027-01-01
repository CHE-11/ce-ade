import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const cwd = resolve("desktop/src-tauri/target/plugin-checks/headroom");
mkdirSync(cwd,{recursive:true});
const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|PATHEXT|COMSPEC|LOCALAPPDATA|APPDATA|PROGRAMFILES)$/i.test(key)));
const child=spawn(process.argv[2]??(process.platform==="win32"?"uvx.exe":"uvx"),["--from","headroom-ai[mcp]==0.46.0","headroom","mcp","serve"],{
  cwd,windowsHide:true,env:{...env, HOME:cwd,USERPROFILE:cwd,UV_CACHE_DIR:resolve(cwd,"uv-cache"),HEADROOM_TELEMETRY:"off"},
  stdio:["pipe","pipe","inherit"],
});
const lines=createInterface({input:child.stdout});
let serial=0;
function request(method,params) {
  const id=++serial;
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>fail(Error("Timed out: "+method)),180000);
    const fail=e=>{cleanup();reject(e);};
    const closed=code=>fail(Error("Headroom exited "+code));
    const receive=line=>{
      let message;
      try {message=JSON.parse(line);}catch{return;}
      if(message.id!==id)return;
      cleanup();
      if(message.error||message.result?.isError)reject(Error(JSON.stringify(message).slice(0,400)));
      else resolve(message.result);
    };
    function cleanup(){clearTimeout(timer);lines.off("line",receive);child.off("exit",closed);child.off("error",fail);}
    lines.on("line",receive);
    child.once("exit",closed);
    child.once("error",fail);
    child.stdin.write(JSON.stringify({jsonrpc:"2.0",id,method,params})+"\n");
  });
}
try {
  await request("initialize",{protocolVersion:"2025-03-26",capabilities:{},clientInfo:{name:"ce-ade-check",version:"1"}});
  child.stdin.write(JSON.stringify({jsonrpc:"2.0",method:"notifications/initialized"})+"\n");
  const {tools}=await request("tools/list",{});
  console.log(tools.map(t=>t.name));
  const content=JSON.stringify(Array.from({length:400},(_,i)=>({job:i,state:"completed",event:"simulated data for ce-ade retrieval check"})));
  const call=async(name,args)=>{
    const result=await request("tools/call",{name,arguments:args});
    const text=result.content[0].text;
    try{return JSON.parse(text);}catch{return text;}
  };
  const compressed=await call("headroom_compress",{content});
  const hash=compressed.hash??String(compressed).match(/hash[^a-z0-9]+([a-f0-9]{8,})/i)?.[1];
  assert.ok(hash,JSON.stringify(compressed).slice(0,350));
  const original=await call("headroom_retrieve",{hash});
  const value=original.original_content??original.original??original.content??original;
  assert.ok((typeof value==="string"?value:JSON.stringify(value)).includes(content),JSON.stringify(original).slice(0,220));
  console.log("Headroom compression and retrieval passed",compressed.original_tokens,compressed.compressed_tokens);
} finally {
  child.stdin.end();
  lines.close();
  setTimeout(()=>child.kill(),3000).unref();
}
