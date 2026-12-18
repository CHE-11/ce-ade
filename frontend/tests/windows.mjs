import { build } from "vite";
import { fileURLToPath } from "node:url";

export async function windowBundle(profile) {
  const local = path => fileURLToPath(new URL(path, import.meta.url));
  const result = await build({
    oxc: { jsx: { runtime: "automatic" } }, root: local("../"), configFile: false, logLevel: "error",
    resolve: { alias: { "@": local("../src") } },
    define: { TEST_PROJECT: JSON.stringify(profile), "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      lib: { entry: local("./windows.tsx"), formats: ["iife"], name: "WindowFixture" },
    },
  });
  return [result].flat()[0].output.find(item => item.type === "chunk").code;
}
