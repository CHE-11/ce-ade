import assert from "node:assert/strict";
import test from "node:test";
import { devices, dimension, rotate, resize, frame, dragDistance, preset, environment, mobile } from "./browser-viewport.ts";

test("dragging tracks the moving edge across the overflow threshold", () => {
  assert.equal(dragDistance(300, 424, 10), 20);
  assert.equal(dragDistance(500, 424, 10), 10);
  assert.equal(dragDistance(380, 424, 20), 30);
  assert.equal(dragDistance(410, 424, -20), -30);
  assert.equal(dragDistance(400, 424, 0), 0);
});

test("presets rotate twice, center and fit without changing dimensions", () => {
  assert.equal(new Set(devices.map(d => d.id)).size, devices.length);
  for (const size of ["320x568","375x667","390x844","430x932","412x915","768x1024","820x1180","1024x1366","1366x768","1440x900","1920x1080"]) {
    assert.ok(devices.some(d => d.width+"x"+d.height === size));
  }
  for (const {id:presetId,width,height} of devices) {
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
      const changed = resize(p,20*scale,-10*scale,scale);
      assert.deepEqual([changed.presetId,changed.width,changed.height,changed.scale],[null,width+20,height-10,"fit"]);
    }
  }
});
test("mobile chrome follows orientation, resizing and device defaults", () => {
  const phone = {...preset("iphone-16",0,0),keyboard:true,installed:true};
  assert.deepEqual([phone.width,phone.height],[393,852]);
  assert.equal(environment(phone).top,59);
  assert.equal(environment(rotate(phone)).left,59);
  assert.equal(environment({...phone,homeBar:false}).bottom,34);
  assert.equal(environment({...phone,cutout:false,installed:false}).top,0);
  assert.equal(environment({...phone,cutout:false}).style,"none");
  assert.deepEqual(environment(resize(phone,10,0,1)),environment(phone));
  assert.equal(environment(resize(phone,500,0,1)),undefined);
  assert.equal(environment(preset("pixel-9",0,0)).style,"punch");
  assert.equal(environment(preset("iphone-16e",0,0)).style,"notch");
  assert.equal(mobile(preset("ipad-air",0,0)),false);
  assert.equal(mobile(rotate(preset("responsive",767,900))),true);
  assert.equal(environment(preset("laptop",0,0)),undefined);
});
test("installed geometry follows orientation independently of decorations", () => {
  const edges = e => [e.top,e.right,e.bottom,e.left];
  const max = e => [e.topMax,e.rightMax,e.bottomMax,e.leftMax];
  for (const [id, portrait, landscape] of [
    ["iphone-se",[20,0,0,0],[0,0,0,0]],
    ["iphone-16e",[47,0,34,0],[0,47,21,47]],
    ["iphone-16",[59,0,34,0],[0,59,21,59]],
    ["iphone-16-pro",[62,0,34,0],[0,62,21,62]],
    ["pixel-9",[58,0,24,0],[0,0,24,58]],
    ["galaxy-s24",[34,0,15,0],[30,0,15,34]],
  ]) {
    const p = preset(id,0,0);
    for (const screen of [p,rotate(p)]) {
      assert.deepEqual(edges(environment(screen)),[0,0,0,0]);
      assert.deepEqual(max(environment(screen)),[0,0,0,0]);
      const app = environment({...screen,installed:true,cutout:false,homeBar:false});
      assert.deepEqual(edges(app),screen === p ? portrait : landscape);
      assert.deepEqual(max(app),portrait.map((v,i)=>Math.max(v,landscape[i])));
    }
  }
  assert.equal(mobile(preset("responsive",768,900)),false);
});

test("dimensions stay within the supported integer range",()=>{
  assert.deepEqual([NaN,Infinity,-1,0,150.5,8192].map(dimension),[100,100,100,100,151,4096]);
});
