import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const hooks = registerHooks({resolve(name,context,next) {
  if (["./changes-model","./agent-edits","./paths","./tree"].includes(name)) return next(name+".ts",context);
  return next(name,context);
}});
const { corroborate, capturedFiles, reportedFiles, rememberTurn, useTurns, forgetTurns, turnProjectPath, capturedFileDiff } = await import("./turn-changes.ts");
hooks.deregister();

const edit = (oldText,newText) => ({kind:"tool",status:"completed",content:[{type:"diff",path:"a.ts",oldText,newText}]});

test("merge complete tool edits and reject gaps or missing before-images",()=>{
  assert.deepEqual(reportedFiles("/repo",[edit("one","two"),edit("two","three")])[0].pair,{before:"one",after:"three"});
  assert.deepEqual(reportedFiles("/repo",[edit("one","two"),edit("two","one")]),[]);
  assert.equal(reportedFiles("/repo",[edit(undefined,"new")])[0].status,"unavailable");
  assert.equal(reportedFiles("/repo",[edit("first","second"),edit("unrelated","last")])[0].pair,undefined);
});

test("tool evidence requires a matching before and after for the same project and turn",()=>{
  const files=capturedFiles({files:[{repo:"/repo",path:"a.ts",pair:{before:"before",after:"after"}}]});
  rememberTurn("/repo","a","s","match","label",files,false);
  corroborate("match","/repo",[{...edit("before","different"),turnId:"match"}]);
  assert.ok(!useTurns.getState().turns[0].files[0].confirmed);
  corroborate("match","/repo",[{...edit("before","after"),turnId:"match"}]);
  assert.equal(useTurns.getState().turns[0].files[0].confirmed,true);
  forgetTurns("/repo","a","s");
});

test("moves never cross a checkout boundary",()=>{
  const moved=capturedFiles({files:[
    {repo:"one",path:"a",pair:{before:"original",after:null}},
    {repo:"two",path:"b",pair:{before:null,after:"original"}},
    {repo:"one",path:"c",pair:{before:null,after:"original"}},
  ]});
  assert.equal(moved.length,2);
  assert.equal(moved[0].status,"added");
  assert.equal(moved[1].previousPath,"a");
});

test("reused turn IDs cannot displace another project's files or jobs",()=>{
  rememberTurn("one","a","s","shared","first",[],false);
  rememberTurn("two","a","s","shared","second",[],false);
  rememberTurn("one","a","s","shared","updated",[],false);
  assert.deepEqual(useTurns.getState().turns.map(t=>t.label),["updated","second"]);
  forgetTurns("one","a","s");
  assert.equal(useTurns.getState().turns[0].project,"two");
  forgetTurns("two","a","s");
});

test("an oversized first fallback preserves the path without retaining the text",()=>{
  const files=capturedFiles({files:[{repo:"p",path:"big",pair:{before:null,after:"x".repeat(24*1024*1024+1)}}]});
  rememberTurn("p","a","s","big","label",files,false);
  const [turn]=useTurns.getState().turns;
  assert.equal(turn.partial,true);
  assert.equal(turn.size,0);
  assert.equal(turn.files[0].path,"big");
  assert.equal(turn.files[0].pair,undefined);
  assert.match(turn.files[0].error,/memory limit/);
  forgetTurns("p","a","s");
});

test("turn retention is bounded and deletion is scoped to the owning session",()=>{
  for(let i=0;i<70;i++) rememberTurn("p","a","s","turn-"+i,"test",[],false);
  assert.equal(useTurns.getState().turns.length,64);
  rememberTurn("other","a","s","other-turn","test",[],false);
  forgetTurns("p","a","s");
  assert.deepEqual(useTurns.getState().turns.map(t=>t.revision),["other-turn"]);
  forgetTurns("other","a","s");
});

test("capture paths stay project-relative across nested checkouts",()=>{
  assert.equal(turnProjectPath("/repo",{repo:"/repo",path:"src/a.ts"}),"src/a.ts");
  assert.equal(turnProjectPath("/repo",{repo:"/repo/companion",path:"src/app.ts"}),"companion/src/app.ts");
  assert.equal(turnProjectPath("C:\\repo",{repo:"C:\\repo\\companion",path:"src\\app.ts"}),"companion/src/app.ts");
  assert.equal(turnProjectPath("/repo",{repo:"/other",path:"a.ts"}),null);
  assert.equal(turnProjectPath("/repo",{repo:"/repo",path:"../secret"}),null);
  assert.deepEqual(capturedFileDiff({pair:{before:"old",after:"new"}}),{oldText:"old",newText:"new"});
  assert.deepEqual(capturedFileDiff({pair:{before:"gone",after:null}}),{oldText:"gone",newText:undefined});
  assert.equal(capturedFileDiff({}),null);
});
