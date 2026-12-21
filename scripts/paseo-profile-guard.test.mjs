import test from "node:test";
import assert from "node:assert/strict";
import {profileGuard,checkConfiguration,threadFailure,startupFailure,isolatedThreadEvidence} from "./paseo-profile-guard.mjs";

const cwd = "C:\\fixtures\\probe-chat Ω-123456";
const start = {cwd,approvalPolicy:"never"};
const turn = {threadId:"new"};
test("configuration rejects extra roots, inherited grants and network access",()=>{
  const filesystem = {":root":"deny",":minimal":"read",[cwd]:"read"};
  const check = overrides => checkConfiguration({permissions:{"ce-ade-probe":{
    filesystem,network:{enabled:false},...overrides}}},cwd);
  assert.deepEqual(check({}),{rootDenied:true,directoryReadable:true,exactScope:true,extraEntries:0});
  assert.equal(check({filesystem:{...filesystem,glob_scan_max_depth:null}}).exactScope,true);
  assert.equal(check({filesystem:{...filesystem,glob_scan_max_depth:"read"}}).exactScope,false);
  for (const overrides of [{filesystem:{...filesystem,other:"read"}},{extends:":workspace"},
      {network:{enabled:true}},{network:{}},{filesystem:null}])
    assert.equal(check(overrides).exactScope,false);
  assert.equal(check({filesystem:{...filesystem,":root":"read"}}).rootDenied,false);
  assert.equal(check({filesystem:{...filesystem,[cwd]:"write"}}).directoryReadable,false);
});

test("classify thread failures without exposing server details",()=>{
  assert.equal(startupFailure("windows.allow_mxc = false (set by secret)"),"mxc-prohibited");
  assert.equal(startupFailure("private"),"startup-error");
  assert.equal(threadFailure({message:"cannot locate required Windows platform directory: private"}),"platform-error");
  assert.equal(threadFailure({message:"requires effective `:root` read access"}),"root-required");
  assert.equal(threadFailure({message:"private"}),"thread-error");
  assert.equal(threadFailure(null),"policy-mismatch");
});
test("tool-free reviewer needs explicit confirmation, identity and absence of environments",()=>{
  const result = {...start,isolatedDynamicTools:true,thread:{id:"test",cwd,ephemeral:true,environments:[]},
    activePermissionProfile:{id:"ce-ade-probe",extends:null},instructionSources:[],
    sandbox:{type:"readOnly",networkAccess:false}};
  const passes = r=>Object.values(isolatedThreadEvidence(r,cwd)).every(Boolean);
  assert.ok(passes(result));
  for (const change of [r=>delete r.isolatedDynamicTools,r=>r.thread.ephemeral=false,
    r=>r.thread.environments=null,r=>r.thread.environments.push({id:"local"}),
    r=>r.instructionSources.push("private"),r=>r.activePermissionProfile.extends=":workspace",
    r=>delete r.activePermissionProfile,r=>r.thread.cwd="other",r=>r.thread.id=" ",
    r=>r.sandbox.networkAccess=true,r=>r.approvalPolicy="on-request"]) {
    const copy = structuredClone(result);
    change(copy);
    assert.equal(passes(copy),false);
  }
  assert.equal(passes(null),false);
});
function response() {
  return {id:0,result:{...start,thread:{id:"new"},permissionProfile:{id:"ce-ade-probe"},
    sandbox:{type:"readOnly",networkAccess:false,readOnlyAccess:{type:"restricted",readableRoots:[cwd]}}}};
}
function pending() {
  const guard = profileGuard(cwd);
  assert.equal(guard.start(0,start),true);
  return guard;
}
test("only the matching startup response admits a single probe turn",()=>{
  const guard = pending();
  assert.equal(guard.owns("new"),false);
  assert.equal(guard.response({id:1,result:{}}),undefined);
  assert.equal(guard.response({id:0,method:"notification"}),undefined);
  assert.equal(guard.response(response()),true);
  assert.equal(guard.owns("new"),true);
  assert.equal(guard.owns("other"),false);
  assert.equal(guard.turn(turn),true);
  assert.equal(guard.turn(turn),false);
});
test("missing, ambiguous or broader permissions cannot start a turn",()=>{
  for (const change of [
    r=>delete r.sandbox,
    r=>delete r.sandbox.readOnlyAccess,
    r=>r.sandbox.readOnlyAccess.type="fullAccess",
    r=>r.sandbox.type="workspaceWrite",
    r=>r.sandbox.networkAccess=true,
    r=>r.sandbox.readOnlyAccess.readableRoots.push("C:\\fixtures"),
    r=>r.sandbox.readOnlyAccess.readableRoots=[cwd+"\\.."],
    r=>r.approvalPolicy="on-request",
    r=>r.cwd="C:\\fixtures",
    r=>r.permissionProfile.id="other",
    r=>delete r.permissionProfile,
    r=>r.activePermissionProfile={id:"other"},
    r=>r.activePermissionProfile={id:"ce-ade-probe",extends:":workspace"},
    r=>r.permissions=":workspace",
    r=>r.thread.cwd="other",
    r=>r.runtimeWorkspaceRoots=[cwd,"C:\\fixtures"],
    r=>delete r.thread,
  ]) {
    const guard = pending();
    const msg = response();
    change(msg.result);
    assert.equal(guard.response(msg),false);
    guard.response(response());
    assert.equal(guard.turn(turn),false);
  }
});
test("environment, tool and capability overrides invalidate the probe at startup and on turn",()=>{
  for (const patch of [{config:{}},{sandbox:"read-only"},{environments:[{id:"other"}]},
      {selectedCapabilityRoots:[]},{dynamicTools:[]},{approvalsReviewer:"auto_review"},
      {runtimeWorkspaceRoots:["C:\\fixtures"]},{isolatedDynamicTools:true}]) {
    assert.equal(profileGuard(cwd).start(0,{...start,...patch}),false);
    const guard = pending();
    assert.equal(guard.response(response()),true);
    assert.equal(guard.turn({...turn,...patch}),false);
    assert.equal(guard.owns("new"),false);
  }
});
test("failed startup, premature turns, overrides and switched threads stay blocked",()=>{
  const failed = pending();
  assert.equal(failed.response({id:0,error:{message:"platform-error"}}),false);
  assert.equal(failed.turn(turn),false);
  const early = pending();
  assert.equal(early.turn(turn),false);
  early.response(response());
  assert.equal(early.turn(turn),false);
  for (const patch of [{threadId:"other"},{cwd:"C:\\other"},{config:{}},{sandboxPolicy:{}},
    {permissions:"other"},{approvalPolicy:"on-request"}]) {
    const guard = pending();
    guard.response(response());
    assert.equal(guard.turn({...turn,...patch}),false);
    assert.equal(guard.turn(turn),false);
  }
});
