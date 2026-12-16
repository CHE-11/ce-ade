import { build } from "vite";
import { fileURLToPath } from "node:url";

export async function taskBundle() {
  const local = path => fileURLToPath(new URL(path, import.meta.url));
  const result = await build({
    root: local("../"), configFile: false, logLevel: "error",
    resolve: { alias: { "@": local("../src") } },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      lib: { entry: local("./task-cleanup.ts"), formats: ["iife"], name: "TaskFixture" },
    },
  });
  return [result].flat()[0].output.find(item => item.type === "chunk").code;
}
