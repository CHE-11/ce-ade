import test from "node:test";
import assert from "node:assert/strict";
import { appliedFiles, verificationReport, repairTasks } from "./swarm-verification.ts";

const worker = (file,status="applied") => ({id:file,task:{file,role:"Author",difficulty:1},draft:{status}});
const workers = [worker("frontend/src/view.ts"),worker("src/main.rs"),worker("src/other.rs","rejected"),worker("src/view.ts","proposed")];
const run = {status:"failed",summary:"Two failed",attempt:0,durationMs:10,newLspErrors:[],checks:[]};
const check = {id:"ts",name:"Check",status:"failed",summary:"failed",cwd:"C:\\Repo\\frontend",exitCode:1,durationMs:10};

test("only applied files enter validation and diagnostics resolve relative to check cwd",()=>{
  assert.deepEqual(appliedFiles(workers),["frontend/src/view.ts","src/main.rs"]);
  const output = "src/view.ts(2,19): error TS123: unknown name\nview.ts(2,19): error TS444: unrelated";
  const report = verificationReport("C:\\Repo",workers,{...run,checks:[{...check,output}]});
  assert.equal(report.assignments.length,1);
  const [repair] = repairTasks(report);
  assert.equal(repair.file,"frontend/src/view.ts");
  assert.match(repair.goal,/TS123/);
  assert.doesNotMatch(repair.goal,/TS444/);
  assert.equal(repair.difficulty,2);
});

test("compiler errors and editor diagnostics group by owner without taking rejected or external files",()=>{
  const output = "error[E007]: invalid\n --> src/main.rs:1:5\nerror: unrelated\n --> src/other.rs:3:2\nD:/repo/src/main.rs:2:1: error: external";
  const report = verificationReport("C:/repo",workers,{...run,checks:[{...check,cwd:".",output}],
    newLspErrors:[{path:"C:/Repo/src/main.rs",line:8,column:3,message:"Editor error"}]});
  assert.equal(report.assignments.length,1);
  assert.equal(report.assignments[0].issues.length,2);
  assert.match(repairTasks(report)[0].goal,/E007/);
  assert.equal(repairTasks({...report,status:"cancelled"}).length,0);
});

test("pnpm nested tsc output targets the child package even when a root path also matches",()=>{
  const output = "$ pnpm --dir frontend exec tsc --noEmit\nsrc/view.ts(42,7): error TS1005: expected brace";
  const report = verificationReport("C:/repo",[...workers,worker("src/view.ts")],{
    ...run,checks:[{...check,cwd:"C:/repo",command:"pnpm ts:check",output}],
  });
  assert.deepEqual(repairTasks(report).map(t=>t.file),["frontend/src/view.ts"]);
});

test("no automatic assignments from arbitrary prose, warnings or successful output",()=>{
  const output = "See src/main.rs:4:3: error in example\nwarning: unused\n --> src/main.rs:3:4";
  const report = verificationReport("C:/repo",workers,{...run,checks:[{...check,cwd:".",output},
    {...check,status:"passed",output:"src/view.ts:3:2: error: ignored"}]});
  assert.deepEqual(repairTasks(report),[]);
});
