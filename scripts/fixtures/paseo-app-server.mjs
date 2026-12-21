// JSONL peer for the Windows launcher tests. Never execute a tool or a prompt.
import {createInterface} from "node:readline";
import assert from "node:assert/strict";

const cwd = process.cwd();
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(line);
  if (method === "thread/start") {
    assert.equal(params.permissions,"ce-ade-probe");
    assert.equal(params.approvalPolicy,"never");
    assert.deepEqual(params.config.permissions["ce-ade-probe"],{
      filesystem:{":root":"deny",":minimal":"read",[cwd]:"read"},network:{enabled:false}});
    const roots = process.argv.includes("--extra-root") ? [cwd,"C:\\"] : [cwd];
    console.log(JSON.stringify({id,result:{cwd,approvalPolicy:"never",thread:{id:"owned",cwd},
      activePermissionProfile:{id:"ce-ade-probe",extends:null},
      sandbox:{type:"readOnly",networkAccess:false,readOnlyAccess:{type:"restricted",readableRoots:roots}}}}));
  } else if (method === "turn/start") {
    console.log(JSON.stringify({id,result:{received:true}}));
  } else throw Error("unexpected forwarded RPC");
}
