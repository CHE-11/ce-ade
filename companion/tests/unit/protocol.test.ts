import {expect,it} from "vitest";
import {validFrame,type Frame} from "../../src/lib/protocol";
import {randomUUID} from "node:crypto";
it("limits frame size and role",()=>{
  const frame:Frame={type:"command",from:randomUUID(),to:randomUUID(),thread:randomUUID(),id:randomUUID(),body:"A".repeat(48)};
  expect(validFrame(frame,"mobile")).toBe(true);
  expect(validFrame(frame,"desktop")).toBe(false);
  expect(validFrame({...frame,id:""},"mobile")).toBe(false);
  expect(validFrame({...frame,body:"A".repeat(2000001)},"mobile")).toBe(false);
});
