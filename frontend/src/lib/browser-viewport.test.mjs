import assert from "node:assert/strict";
import test from "node:test";
import { devices, dimension, rotate, resize, frame, dragDistance } from "./browser-viewport.ts";

test("dragging tracks the moving edge across the overflow threshold", () => {
  assert.equal(dragDistance(300, 424, 10), 20);
  assert.equal(dragDistance(500, 424, 10), 10);
  assert.equal(dragDistance(380, 424, 20), 30);
  assert.equal(dragDistance(410, 424, -20), -30);
  assert.equal(dragDistance(400, 424, 0), 0);
});

test("presets rotate twice, center and fit without changing dimensions", () => {
  assert.deepEqual(devices.map(d => d.slice(2).join("x")), ["320x568","375x667","390x844","430x932","412x915","768x1024","820x1180","1024x1366","1366x768","1440x900","1920x1080"]);
  for (const [,presetId,width,height] of devices) {
    const p = { presetId,width,height,scale:"fit" };
    assert.deepEqual(rotate(rotate(p)),p);
    assert.equal(rotate(p).height,width);
    for (const [w,h] of [[200,800],[1440,200],[1200,1200]]) {
      const f = frame(p,w,h);
      assert.ok(f.width <= w-23.99 && f.height <= h-23.99);
      assert.ok(Math.abs(f.left*2 + f.width - w)<0.001);
      assert.ok(Math.abs(f.top*2 + f.height - h)<0.001);
    }
    for (const scale of [.25,.5,.75,1,1.25,1.5]) {
      assert.equal(frame({...p,scale},300,400).width,width*scale);
      assert.deepEqual(resize(p,20*scale,-10*scale,scale),{...p,presetId:null,width:width+20,height:height-10});
    }
  }
});
test("dimensions stay within the supported integer range",()=>{
  assert.deepEqual([NaN,Infinity,-1,0,150.5,8192].map(dimension),[100,100,100,100,151,4096]);
});
