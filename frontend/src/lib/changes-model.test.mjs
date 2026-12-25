import test from "node:test";
import assert from "node:assert/strict";
import { anchorAfterRefresh, fileOffsets, fileAt, fileKey, observed, ordered, totals, lineCounts } from "./changes-model.ts";
import { diffLines } from "./line-diff.ts";

test("scroll anchoring survives height changes, folding, removal and replacement", () => {
  const before = {keys:["a","b","c"],offsets:[0,100,200,300]};
  const resized = {keys:before.keys,offsets:[0,300,400,500]};
  assert.deepEqual(anchorAfterRefresh(before,resized,150),{key:"b",top:350});
  assert.deepEqual(anchorAfterRefresh(before,{keys:before.keys,offsets:[0,100,133,233]},150),{key:"b",top:132});
  const removed = {keys:["x","a","c"],offsets:[0,30,70,90]};
  assert.deepEqual(anchorAfterRefresh(before,removed,150),{key:"c",top:70});
  assert.deepEqual(anchorAfterRefresh(before,{keys:["other"],offsets:[0,50]},220),{key:"other",top:0});
});

test("virtual document navigation stays bounded across a thousand files and height changes", () => {
  const keys = Array.from({length:1000},(_,i)=>String(i));
  const heights = new Map([["2",500]]);
  const offsets = fileOffsets(keys,new Set(["1"]),heights);
  assert.equal(offsets[3],621);
  assert.equal(fileAt(offsets,620),2);
  assert.equal(fileAt(offsets,621),3);
  assert.equal(fileAt(offsets,Infinity),999);
  for (const i of [0,100,998]) {
    const top=offsets[i];
    assert.equal(fileAt(offsets,top),i);
    assert.ok(fileAt(offsets,top+1200)-fileAt(offsets,top-400)<25);
  }
});

test("repository and stage are both part of file identity", () => {
  const file = observed("a","same.txt");
  const files = [file,{...file,repo:"b"},{...file,scope:"Unstaged"},{...file,scope:"Staged"}];
  assert.equal(new Set(files.map(fileKey)).size,4);
  assert.equal(ordered(files)[0].scope,"Staged");
  assert.equal(file.status,"unavailable");
  assert.deepEqual(totals(files),{added:0,removed:0,unknown:4});
});

test("net changed lines and empty files preserve zero versus missing statistics", () => {
  const pair = {before:"old\nkeep\n",after:"new\nkeep\nextra\n"};
  const file = {...observed("a","x",pair),...lineCounts(diffLines(pair.before,pair.after))};
  assert.deepEqual(totals([file]),{added:2,removed:1,unknown:0});
  assert.equal(observed("b","x",{before:null,after:""}).status,"added");
  assert.equal(observed("b","x",{before:"",after:null}).status,"deleted");
  assert.deepEqual(lineCounts(diffLines("","")),{additions:0,deletions:0});
});
