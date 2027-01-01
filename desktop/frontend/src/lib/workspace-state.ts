import { saveWorkspaceState, workspaceState } from "./git-client";
import { projectKey, projectOwners as owners } from "./paths";

type State = Record<string, unknown>;

// Secondary windows own ephemeral layouts. Only main restores and saves the startup workspace.
export function secondaryWindow() {
  return typeof window !== "undefined" && "__ceSecondary" in window;
}

const SAVE_DELAY_MS = 400;

let state: State = {};
const ownedKey = /^(editor:|agent:|agent-projects:|agent-draft:|agent-work-mode:|agent-plan:agent-work-mode:|agent-plan:|agent-chat-options:|chat-stats:|agent-skills:|skill-links:|ade-validation-prefs:)([^\0]+)(.*)$/s;

function storageKey(key: string) {
  const match = ownedKey.exec(key);
  if (!match) return key;
  const id = owners.get(projectKey(match[2]));
  return id ? match[1] + id + match[3] : key;
}

export function registerSavedProjects(projects: readonly { id: string; path: string }[]) {
  for (const project of projects) owners.set(projectKey(project.path), project.id);
  migrateKeys();
}

function migrateKeys() {
  const next = { ...state };
  for (const [key, value] of Object.entries(state)) {
    const target = storageKey(key);
    if (target === key) continue;
    if (!Object.hasOwn(next, target)) next[target] = value;
    delete next[key];
  }
  state = next;
}

export function registerProjectState(id: string, path: string, previous?: string) {
  const current = projectKey(path);
  const old = previous && projectKey(previous);
  for (const [key, owner] of owners) {
    if (owner === id && key !== current) owners.delete(key);
  }
  owners.set(current, id);
  if (old && old !== current && !owners.has(old)) owners.set(old, id);
  migrateKeys();
  const next = state;
  if (old && old !== current && owners.get(old) === id) owners.delete(old);
  if (previous && old !== current) {
    const editor = next["editor:" + id];
    if (editor && typeof editor === "object") {
      const rebase = (value: unknown) => {
        if (typeof value !== "string") return value;
        const prefix = value.slice(0, previous.length);
        if (projectKey(prefix) !== old || !/^([/\\]|$)/.test(value.slice(previous.length))) return value;
        return path + value.slice(previous.length);
      };
      next["editor:" + id] = JSON.parse(JSON.stringify(editor), (key, value) => {
        if (key === "recent" && Array.isArray(value)) return value.map(rebase);
        return ["repo", "cwd", "path"].includes(key) ? rebase(value) : value;
      });
    }
    const tree = next["projects-tree"];
    if (old && tree && typeof tree === "object" && Object.hasOwn(tree, old)) {
      const expanded = { ...tree } as Record<string, boolean>;
      expanded[id] = expanded[old];
      delete expanded[old];
      next["projects-tree"] = expanded;
    }
  }
}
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
  loading ??= (secondaryWindow() ? Promise.resolve<State>({}) : workspaceState())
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
  const value = state[storageKey(key)];
  if (key === "projects-tree" && value && typeof value === "object") {
    const paths = new Map(Array.from(owners, ([path, id]) => [id, path]));
    return Object.fromEntries(Object.entries(value).map(([id, open]) => [paths.get(id) ?? id, open])) as T;
  }
  return value === undefined ? fallback : (value as T);
}

/** Enumerate saved projects without reading the workspace file again. */
export function stateEntries(prefix: string): [string, unknown][] {
  const stored = storageKey(prefix);
  return Object.entries(state).filter(([key]) => key.startsWith(stored))
    .map(([key, value]) => [prefix + key.slice(stored.length), value]);
}

function flush() {
  timer = null;
  const snapshot = { ...state };
  if (secondaryWindow()) return;
  saving = saving.then(() => saveWorkspaceState(snapshot)).catch(() => undefined);
}

/** Updates one key and saves shortly after. Unknown keys written by newer builds are kept. */
export function writeState(key: string, value: unknown) {
  key = storageKey(key);
  if (key === "projects-tree" && value && typeof value === "object") {
    value = Object.fromEntries(Object.entries(value).map(([path, open]) => [owners.get(path) ?? path, open]));
  }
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
