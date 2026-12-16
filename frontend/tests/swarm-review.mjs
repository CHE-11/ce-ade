import { build } from "vite";
import { fileURLToPath } from "node:url";

export async function reviewBundle() {
  const local = path => fileURLToPath(new URL(path, import.meta.url));
  const result = await build({
    root:local("../"), configFile:false, logLevel:"error",
    resolve:{alias:[
      {find:/^\.\.\/\.\.\/lib\/stores\/(editor|settings)$/, replacement:local("./swarm-review-services.ts")},
      {find:"@",replacement:local("../src")},
    ]},
    esbuild:{jsx:"automatic"},
    define:{"process.env.NODE_ENV": JSON.stringify("production")},
    build:{write:false,lib:{entry:local("./swarm-review.tsx"),formats:["iife"],name:"SwarmReview"}},
  });
  return [result].flat()[0].output.find(item=>item.type==="chunk").code;
}
