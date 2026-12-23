import type { AgentSettings } from "../../../types/git";

const keys = ["runtime", "defaultAgent", "models", "thinking", "modelFast", "modelThinking", "hiddenModels", "enabledAgents", "agentOrder"] as const;
type Preferences = Pick<AgentSettings, typeof keys[number]>;

export function equalSettings(a: unknown, b: unknown) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// Rebase independent provider/model edits. Arrays represent ordered selections.
function rebase(base: unknown, local: unknown, remote: unknown): unknown {
  if (equalSettings(local, base)) return remote;
  if (record(local) && (base === undefined || record(base)) && (remote === undefined || record(remote))) {
    const result = { ...remote };
    for (const key of new Set([...Object.keys(base ?? {}), ...Object.keys(local)])) {
      const next = rebase(base?.[key], local[key], remote?.[key]);
      if (next === undefined) delete result[key];
      else result[key] = next;
    }
    return result;
  }
  return local;
}

export function withPreferences<T extends Preferences>(local: T, remote: Preferences, base: Preferences = local): T {
  const next = { ...local };
  for (const key of keys) {
    const value = rebase(base[key], local[key], remote[key]);
    if (key === "runtime" && value === undefined) delete next.runtime;
    else Object.assign(next, { [key]: value });
  }
  return equalSettings(local, next) ? local : next;
}

// A save or folder switch invalidates reads already in flight.
export function refreshQueue<T>(read: () => Promise<T>, apply: (value: T) => void, fail: (error: unknown) => void) {
  let version = 0;
  let running = false;
  let queued = false;
  return {
    invalidate() { version++; queued = false; },
    async refresh() {
      if (running) { queued = true; return; }
      running = true;
      do {
        queued = false;
        const start = version;
        try {
          const value = await read();
          if (start === version) apply(value);
        } catch (error) {
          if (start === version) fail(error);
        }
      } while (queued);
      running = false;
    },
  };
}
