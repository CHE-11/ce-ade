import {randomBytes} from "node:crypto";
import {digest,registry} from "../server/auth.mjs";

const [account,...pairs] = process.argv.slice(2);
if (!pairs.length || pairs.length%2) throw Error("Usage: pnpm enroll personal office desktop phone mobile");
const tokens = [];
const config = [];
for(let i=0;i<pairs.length;i+=2) {
  const token=randomBytes(32).toString("hex");
  tokens.push([pairs[i],token]);
  config.push({account,device:pairs[i],role:pairs[i+1],tokenHash:digest(token)});
}
registry(config);
console.log("Private device tokens (save individually):");
for(const [device,token] of tokens) console.log(device,token);
console.log("Server configuration (COMPANION_DEVICES):");
console.log(JSON.stringify(config));
