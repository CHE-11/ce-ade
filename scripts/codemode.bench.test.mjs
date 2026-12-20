import test from "node:test";
import assert from "node:assert/strict";
import { fixtures,modes,observe,report } from "./codemode.bench.mjs";

function fixture(workload,mode,cache,sample) {
  const ops=workload==="edit"?["patch:a.txt","patch:b.txt"]:workload==="commit"?["stage:a.txt","commit:a.txt"]:[];
  const enabled=mode==="full" || mode==="readOnly" && !ops.length;
  const call={id:"run",bytes:enabled?20:100,kind:enabled?"execute":"direct",workers:[40],mcpMs:4,
    callMs:49,connectorMs:1,approvalMs:ops.length,
    effects:ops.map(operation=>({operation,approval:{id:operation,invocation:"run",operation,decision:"allow",ms:1}}))};
  return {context:"synthetic",success:true,workload,mode,cache,sample,calls:[call],inferenceIds:enabled?[1]:[1,2,3],
    elapsedMs:enabled?50:100,previousMode:"full",sameSession:true,answer:"ok",state:"expected",
    commit:{parents:["head"],message:"Fixture update",count:1}};
}
const ref={state:"expected",head:"head",answer:"ok"};
test("warm overhead includes provider transport and rejects missing timing",()=>{
  const row=fixture("inspect","readOnly","warm",0);
  row.elapsedMs=200;
  row.calls[0].callMs=121;
  assert.deepEqual(observe(row,ref).overhead,[120]);
  row.calls[0].callMs=12;
  assert.throws(()=>observe(row,ref),/Inconsistent/);
  delete row.calls[0].callMs;
  assert.throws(()=>observe(row,ref),/provider MCP/);
});
test("Code Mode requires correct commits, matching approvals and every worker sample",()=>{
  const row=fixture("commit","full","warm",0);
  observe(row,ref);
  for(const change of [r=>r.commit.message="wrong",r=>r.commit.parents=["other"],r=>r.calls[0].effects[0].approval.operation="other",
    r=>r.calls.push({id:"second",kind:"execute",bytes:0,workers:[],mcpMs:2})]){
    const altered=structuredClone(row);
    change(altered);
    assert.throws(()=>observe(altered,ref));
  }
});
test("Code Mode controls and write workloads gate calls and bytes independently",()=>{
  const rows=[],refs={};
  for(const workload of Object.keys(fixtures)){
    refs[workload]=ref;
    for(const mode of modes)for(const cache of ["cold","warm"])for(let i=0;i<(cache==="cold"?1:10);i++)
      rows.push(fixture(workload,mode,cache,i));
  }
  assert.ok(report(rows,refs).every(r=>r.pass));
  for(const row of rows.filter(r=>r.mode==="full" && ["edit","commit","single"].includes(r.workload))){
    row.calls[0].bytes=200;
    row.inferenceIds=[1,2,3,4];
  }
  assert.equal(report(rows,refs).filter(r=>!r.gates.bytes && !r.gates.inference).length,6);
});
