import {createHash} from "node:crypto";
import {hex,namePattern} from "../src/lib/protocol.ts";

export function digest(token) {
  return createHash("sha256").update(token).digest("hex");
}
export function registry(config) {
  const devices = new Map();
  const names = new Set();
  for (const {account,device,role,tokenHash} of config) {
    const key = account+"/"+device;
    if (![account,device].every(x=>typeof x==="string" && namePattern.test(x)) ||
        !["desktop","mobile"].includes(role) || !hex.test(tokenHash) ||
        names.has(key) || devices.has(tokenHash)) throw Error("Invalid or duplicate Companion device");
    names.add(key);
    devices.set(tokenHash,{account,device,role});
  }
  return token=>typeof token==="string" && hex.test(token) && devices.get(digest(token));
}
