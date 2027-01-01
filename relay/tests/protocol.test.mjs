import { it } from "node:test";
import assert from "node:assert/strict";
import {validFrame} from "../protocol.mjs";
import {randomUUID} from "node:crypto";
it("limits frame size and role",()=>{
  const frame={type:"command",from:randomUUID(),to:randomUUID(),thread:randomUUID(),id:randomUUID(),body:"A".repeat(48)};
  assert.equal(validFrame(frame,"mobile"), true);
  assert.equal(validFrame(frame,"desktop"), false);
  assert.equal(validFrame({...frame,id:""},"mobile"), false);
  assert.equal(validFrame({...frame,body:"A".repeat(2000001)},"mobile"), false);
});
