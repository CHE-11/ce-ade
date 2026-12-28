// Bundled separately. This code only runs inside the sandboxed preview frame.
import React, { type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import * as jsx from "react/jsx-runtime";

const host = document.getElementById("content")!;
const fail = (reason: unknown) => {
  host.textContent = "Component error: " + (reason instanceof Error ? reason.message : String(reason));
  host.setAttribute("role", "alert");
};
new ResizeObserver(([entry]) => {
  // Include any horizontal scrollbar and round up so the viewport never clips a fractional pixel.
  const height = Math.ceil(entry.borderBoxSize[0].blockSize);
  parent.postMessage({ type: "knowledge-component-height", height }, "*");
}).observe(host, { box: "border-box" });
window.addEventListener("error", event => fail(event.message));
window.addEventListener("unhandledrejection", event => fail(event.reason));

try {
  const { modules, names } = JSON.parse(document.getElementById("modules")!.textContent!) as {
    modules: Record<string, string>;
    names: Record<string, string>;
  };
  const cache = new Map<string, Record<string, ComponentType>>();
  function load(name: string) {
    const cached = cache.get(name);
    if (cached) return cached;
    if (!Object.hasOwn(modules, name)) throw new Error("Unknown component: " + name);
    const exports: Record<string, ComponentType> = {};
    cache.set(name, exports);
    const require = (path: string) => {
      if (path === "react") return React;
      if (path === "react/jsx-runtime") return jsx;
      if (!Object.hasOwn(names, path)) throw new Error("Unsupported import: " + path);
      return load(names[path]);
    };
    // Never pass a host function, app state or native bridge into this frame.
    new Function("exports", "require", "React", modules[name])(exports, require, React);
    return exports;
  }
  const components = Object.create(null);
  for (const [alias, name] of Object.entries(names)) {
    if (/^[A-Z]\w*$/.test(alias)) {
      Object.defineProperty(components, alias, { enumerable: true, get: () => load(name).default ?? load(name)[alias] });
    }
  }
  const Entry = load("entry").default as ComponentType<{ components: typeof components }>;
  createRoot(host, { onUncaughtError: fail }).render(React.createElement(Entry, { components }));
} catch (error) {
  fail(error);
}
