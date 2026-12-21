import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdirSync,mkdtempSync,readFileSync} from "node:fs";
import {resolve} from "node:path";
import {createInterface} from "node:readline";

const windows = {skip:process.platform !== "win32",timeout:20000};

async function launch(extraRoot, next) {
  const base = "_reference_/paseo/paseo-testing";
  mkdirSync(base,{recursive:true});
  const cwd = resolve(mkdtempSync(base+"/probe-launcher Ω-"));
  const log = resolve(cwd,"events.txt");
  const child = spawn(process.execPath,[resolve("scripts/paseo-profile-launcher.mjs"),
    resolve("scripts/fixtures/paseo-app-server.mjs"),cwd,log,...(extraRoot ? ["--extra-root"] : [])],
    {cwd,windowsHide:true,timeout:10000});
  const closed = once(child,"close");
  const output = [];
  const send = message => child.stdin.write(JSON.stringify(message)+"\n");
  send({method:"thread/start",id:1,params:{cwd}});
  for await (const line of createInterface({input:child.stdout})) {
    output.push(JSON.parse(line));
    if (output.length === 1) {
      send({id:2,...next});
      child.stdin.end();
    }
  }
  const [code] = await closed;
  return {code,output,notes:readFileSync(log,"utf8").trim().split(/\r?\n/)};
}

const turn = {method:"turn/start",params:{threadId:"owned",input:[]}};
test("launcher injects the exact profile and forwards an owned turn after admission",windows,async()=>{
  const {code,output,notes} = await launch(false,turn);
  assert.equal(code,0);
  assert.deepEqual(output.map(msg=>msg.id),[1,2]);
  assert.ok(notes.indexOf("policy-verified") > 0);
  assert.ok(notes.indexOf("turn/start-inherited") > notes.indexOf("policy-verified"));
});

test("launcher withholds a broad response and blocks a changed environment or command RPC",windows,async()=>{
  for (const [extra,next] of [[true,turn],[false,{...turn,params:{...turn.params,environments:[{}]}}],
      [false,{method:"command/exec",params:{}}]]) {
    const {code,output,notes} = await launch(extra,next);
    assert.equal(code,1);
    assert.deepEqual(output.map(msg=>msg.id),extra ? [] : [1]);
    assert.ok(notes.includes("policy-blocked"));
  }
});
