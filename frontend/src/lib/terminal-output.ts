import { listen } from "@tauri-apps/api/event";
import type { TerminalChunk, TerminalExit } from "../../../types/workbench";

type Listener = (bytes: Uint8Array) => void;
type ExitListener = (code: number | null) => void;
type Inspector = (bytes: Uint8Array) => void;
type RawChunk = string | Uint8Array;

const MAX_FRAME_BYTES = 64 * 1024;
const HIDDEN_BYTE_LIMIT = 512 * 1024;
const EARLY_CHUNK_LIMIT = 200;

const listeners = new Map<number, Listener>();
const exitListeners = new Map<number, ExitListener>();
const inspectors = new Map<number, Inspector>();
const early = new Map<number, string[]>();
const earlyExits = new Map<number, number | null>();
const earlyTimers = new Map<number, number>();

// Output may beat openTerminal's response, or arrive after a tab has gone away.
function expireUnclaimed(id: number) {
  if (earlyTimers.has(id)) return;
  earlyTimers.set(id, window.setTimeout(() => {
    earlyTimers.delete(id);
    early.delete(id);
    earlyExits.delete(id);
  }, 30_000));
}

function cancelExpiry(id: number) {
  const timer = earlyTimers.get(id);
  if (timer !== undefined) window.clearTimeout(timer);
  earlyTimers.delete(id);
}
const held = new Set<number>();
const heldChunks = new Map<number, string[]>();
const hiddenChunks = new Map<number, RawChunk[]>();
const hiddenBytes = new Map<number, number>();
const trimmedNoticePending = new Set<number>();
const visibleIds = new Set<number>();
const frameChunks = new Map<number, RawChunk[]>();
let frame = 0;
let started: Promise<void> | null = null;
let trimmedNotice: Uint8Array | null = null;

function getTrimmedNotice() {
  trimmedNotice ??= new TextEncoder().encode("\r\n\x1b[2m[...earlier output trimmed while hidden...]\x1b[0m\r\n");
  return trimmedNotice;
}

function estimatedBytes(chunk: RawChunk) {
  return typeof chunk === "string" ? Math.floor((chunk.length * 3) / 4) : chunk.length;
}

function decodeChunk(data: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function concatBytes(parts: Uint8Array[]) {
  if (parts.length === 1) return parts[0];
  let length = 0;
  for (const part of parts) length += part.length;
  const merged = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

function scheduleFlush() {
  if (!frame && frameChunks.size > 0) {
    frame = requestAnimationFrame(flushFrame);
  }
}

function appendHidden(id: number, chunks: RawChunk[]) {
  if (chunks.length === 0) return;
  const list = hiddenChunks.get(id) ?? [];
  let total = hiddenBytes.get(id) ?? 0;
  for (const chunk of chunks) {
    list.push(chunk);
    total += estimatedBytes(chunk);
  }
  while (total > HIDDEN_BYTE_LIMIT && list.length > 1) {
    const dropped = list.shift();
    if (dropped !== undefined) total = Math.max(0, total - estimatedBytes(dropped));
    trimmedNoticePending.add(id);
  }
  hiddenChunks.set(id, list);
  hiddenBytes.set(id, total);
}

function deliver(id: number, bytes: Uint8Array) {
  listeners.get(id)?.(bytes);
}

function flushFrame() {
  frame = 0;
  let budget = MAX_FRAME_BYTES;
  const activeIds = [...frameChunks.keys()];
  for (const id of activeIds) {
    const chunks = frameChunks.get(id);
    if (!chunks || chunks.length === 0) {
      frameChunks.delete(id);
      continue;
    }
    if (!visibleIds.has(id)) {
      frameChunks.delete(id);
      appendHidden(id, chunks);
      continue;
    }
    if (budget <= 0) break;

    let used = 0;
    const parts: Uint8Array[] = [];
    if (trimmedNoticePending.delete(id)) {
      parts.push(getTrimmedNotice());
    }
    while (chunks.length > 0 && budget > 0) {
      const next = chunks[0];
      const bytes = typeof next === "string" ? decodeChunk(next) : next;
      if (bytes.length <= budget || (used === 0 && bytes.length <= MAX_FRAME_BYTES)) {
        chunks.shift();
        parts.push(bytes);
        used += bytes.length;
        budget -= bytes.length;
      } else {
        const take = Math.max(1024, budget);
        parts.push(bytes.subarray(0, take));
        chunks[0] = bytes.subarray(take);
        used += take;
        budget = 0;
      }
    }
    frameChunks.delete(id);
    if (chunks.length > 0) {
      // Re-insert at tail so other visible terminals get fair frame slices.
      frameChunks.set(id, chunks);
    }
    if (parts.length > 0) {
      deliver(id, concatBytes(parts));
    }
  }
  scheduleFlush();
}

function enqueue(id: number, data: string) {
  if (!listeners.has(id)) {
    expireUnclaimed(id);
    const list = early.get(id) ?? [];
    list.push(data);
    if (list.length > EARLY_CHUNK_LIMIT) list.shift();
    early.set(id, list);
    return;
  }
  const inspector = inspectors.get(id);
  if (inspector && (!visibleIds.has(id) || held.has(id))) {
    inspector(decodeChunk(data));
  }
  if (held.has(id)) {
    const list = heldChunks.get(id) ?? [];
    list.push(data);
    heldChunks.set(id, list);
    return;
  }
  if (!visibleIds.has(id)) {
    appendHidden(id, [data]);
    return;
  }
  const list = frameChunks.get(id) ?? [];
  list.push(data);
  frameChunks.set(id, list);
  scheduleFlush();
}

export function startTerminalOutput() {
  if (typeof window === "undefined") return Promise.resolve();
  started ??= Promise.all([
    listen<TerminalChunk>("terminal-data", (event) => {
      enqueue(event.payload.id, event.payload.data);
    }),
    listen<TerminalExit>("terminal-exit", (event) => {
      const listener = exitListeners.get(event.payload.id);
      if (listener) listener(event.payload.code ?? null);
      else {
        expireUnclaimed(event.payload.id);
        earlyExits.set(event.payload.id, event.payload.code ?? null);
      }
    }),
  ]).then(() => undefined);
  return started;
}

function ensure() {
  void startTerminalOutput();
}

/** One shared `terminal-data` listener. Output for an unknown id waits until that terminal subscribes. */
export function subscribeTerminalOutput(
  id: number,
  onBytes: Listener,
  options?: { visible?: boolean; onInspect?: Inspector },
) {
  ensure();
  listeners.set(id, onBytes);
  if (exitListeners.has(id)) cancelExpiry(id);
  if (options?.onInspect) inspectors.set(id, options.onInspect);
  const isVisible = options?.visible ?? true;
  if (isVisible) visibleIds.add(id);
  else visibleIds.delete(id);

  const queued = early.get(id);
  if (queued) {
    early.delete(id);
    if (options?.onInspect && !isVisible) {
      for (const chunk of queued) options.onInspect(decodeChunk(chunk));
    }
    if (isVisible) {
      const list = frameChunks.get(id) ?? [];
      list.push(...queued);
      frameChunks.set(id, list);
      scheduleFlush();
    } else {
      appendHidden(id, queued);
    }
  }
  return () => {
    if (listeners.get(id) === onBytes) listeners.delete(id);
    if (options?.onInspect && inspectors.get(id) === options.onInspect) inspectors.delete(id);
  };
}

export function setTerminalInspector(id: number, onInspect: Inspector | null) {
  if (id <= 0) return;
  if (onInspect) inspectors.set(id, onInspect);
  else inspectors.delete(id);
}

export function setTerminalVisible(id: number, visible: boolean) {
  if (id <= 0) return;
  if (visible) {
    visibleIds.add(id);
    if (held.has(id)) return;
    const backlog = hiddenChunks.get(id);
    if (backlog && backlog.length > 0) {
      hiddenChunks.delete(id);
      hiddenBytes.delete(id);
      const list = frameChunks.get(id) ?? [];
      list.push(...backlog);
      frameChunks.set(id, list);
      scheduleFlush();
    }
  } else {
    visibleIds.delete(id);
    const pending = frameChunks.get(id);
    if (pending && pending.length > 0) {
      frameChunks.delete(id);
      appendHidden(id, pending);
    }
  }
}

export function subscribeTerminalExit(id: number, onExit: ExitListener) {
  ensure();
  exitListeners.set(id, onExit);
  if (listeners.has(id)) cancelExpiry(id);
  if (earlyExits.has(id)) {
    const code = earlyExits.get(id) ?? null;
    earlyExits.delete(id);
    onExit(code);
  }
  return () => {
    if (exitListeners.get(id) === onExit) exitListeners.delete(id);
  };
}

export function clearTerminalQueue(id: number) {
  cancelExpiry(id);
  if (id <= 0) return;
  listeners.delete(id);
  exitListeners.delete(id);
  inspectors.delete(id);
  early.delete(id);
  earlyExits.delete(id);
  held.delete(id);
  heldChunks.delete(id);
  hiddenChunks.delete(id);
  hiddenBytes.delete(id);
  trimmedNoticePending.delete(id);
  frameChunks.delete(id);
  visibleIds.delete(id);
}

/**
 * Queues output for one terminal while the pointer is selecting text, then writes it on release.
 * Bytes are kept, not dropped.
 */
export function holdTerminalOutput(id: number, hold: boolean) {
  if (id <= 0) return;
  if (hold) {
    held.add(id);
    return;
  }
  if (!held.delete(id)) return;
  const chunks = heldChunks.get(id);
  heldChunks.delete(id);
  if (!chunks || chunks.length === 0) return;
  if (visibleIds.has(id)) {
    const list = frameChunks.get(id) ?? [];
    list.push(...chunks);
    frameChunks.set(id, list);
    scheduleFlush();
  } else {
    appendHidden(id, chunks);
  }
}
