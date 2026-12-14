import { saveWorkspaceState, workspaceState } from "./git-client";

type State = Record<string, unknown>;

const SAVE_DELAY_MS = 400;

let state: State = {};
let loading: Promise<State> | null = null;
let timer: number | null = null;
let saving: Promise<void> = Promise.resolve();
let beforeFlush: (() => void) | null = null;

/** Runs once, immediately before a pending workspace save is written. */
export function beforeWorkspaceFlush(fn: () => void) {
  beforeFlush = fn;
}

/** Loads saved tabs, layout, and the last project once. Later calls share the same result. */
export function loadWorkspaceState() {
  loading ??= workspaceState()
    .then((loaded) => {
      state = loaded && typeof loaded === "object" && !Array.isArray(loaded) ? loaded : {};
      return state;
    })
    .catch(() => {
      state = {};
      return state;
    });
  return loading;
}

export function readState<T>(key: string, fallback: T): T {
  const value = state[key];
  return value === undefined ? fallback : (value as T);
}

/** Enumerate saved projects without reading the workspace file again. */
export function stateEntries(prefix: string): [string, unknown][] {
  return Object.entries(state).filter(([key]) => key.startsWith(prefix));
}

function flush() {
  timer = null;
  const snapshot = { ...state };
  saving = saving.then(() => saveWorkspaceState(snapshot)).catch(() => undefined);
}

/** Updates one key and saves shortly after. Unknown keys written by newer builds are kept. */
export function writeState(key: string, value: unknown) {
  // Composer blur, suspension and the save timer can all submit the same
  // draft. Objects may be mutable, so only skip equal primitive values.
  if (Object.hasOwn(state, key) && (value === null || typeof value !== "object") && Object.is(state[key], value)) return;
  state = { ...state, [key]: value };
  if (timer !== null) {
    window.clearTimeout(timer);
  }
  timer = window.setTimeout(flush, SAVE_DELAY_MS);
}

export function flushWorkspaceState() {
  beforeFlush?.();
  if (timer !== null) {
    window.clearTimeout(timer);
    flush();
  }
  return saving;
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    void flushWorkspaceState();
  });
}
