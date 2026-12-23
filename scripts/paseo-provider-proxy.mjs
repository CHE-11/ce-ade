// Daemon-side adapter. This process has no access to native host IPC.
import {createConnection} from "node:net";
import {launcherAddress} from "./paseo-launcher-link.mjs";

const transport = createConnection(launcherAddress(process.argv[2]));
const stop = ()=>{
  process.exitCode = 1;
  transport.destroy();
};
transport.on("error",stop);
process.stdin.on("error",stop);
process.stdout.on("error",stop);
transport.on("close",()=>process.stdin.destroy());
transport.on("end",()=>process.stdin.destroy());
process.stdin.pipe(transport).pipe(process.stdout);
