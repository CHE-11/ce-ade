import {expect,it} from "vitest";
import {context,validFrame,type Frame} from "../../src/lib/protocol";
import {randomUUID} from "node:crypto";
it("limits frame size and role and authenticates the target session",()=>{
  const frame:Frame={type:"command",from:randomUUID(),to:randomUUID(),thread:randomUUID(),id:randomUUID(),body:"A".repeat(48)};
  expect(validFrame(frame,"mobile")).toBe(true);
  expect(validFrame(frame,"desktop")).toBe(false);
  expect(validFrame({...frame,id:""},"mobile")).toBe(false);
  expect(validFrame({...frame,body:"A".repeat(2000001)},"mobile")).toBe(false);
  expect(context(frame)).not.toEqual(context({...frame,to:randomUUID()}));
});
