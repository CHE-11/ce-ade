import { listen } from "@tauri-apps/api/event";
import type { TerminalChunk, TerminalExit } from "../../../types/workbench";

type Listener = (bytes: Uint8Array) => void;
type ExitListener = (code: number | null) => void;
type Inspector = (bytes: Uint8Array) => void;
type RawChunk = string | Uint8Array;

const MAX_FRAME_BYTES = 64 * 1024;
const MAX_FRAME_CHUNKS = 512;
const HIDDEN_BYTE_LIMIT = 512 * 1024;
const SELECTION_BYTE_LIMIT = 512 * 1024;
const SELECTION_CHUNK_LIMIT = 4096;
const EARLY_CHUNK_LIMIT = 200;

// Removing the first element of a large array for every PTY read makes
// replay quadratic. Release consumed buffers immediately and compact in bulk.
class Chunks {
  private items: RawChunk[] = [];
  private head = 0;
  get length() { return this.items.length - this.head; }
  get first() { return this.items[this.head]; }
  set first(chunk: RawChunk) { this.items[this.head] = chunk; }
  push(chunk: RawChunk) { this.items.push(chunk); }
  shift() {
    const chunk = this.first;
    this.items[this.head++] = "";
    if (this.head >= 256 && this.head >= this.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    return chunk;
  }
  *[Symbol.iterator]() {
    for (let i = this.head; i < this.items.length; i++) yield this.items[i];
  }
}

const listeners = new Map<number, { onBytes: Listener; processHidden?: boolean }>();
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
const selections = new Map<number, { chunks: Chunks; addedBytes: number }>();
const hiddenChunks = new Map<number, Chunks>();
const hiddenBytes = new Map<number, number>();
const trimmedNoticePending = new Set<number>();
const visibleIds = new Set<number>();
const frameChunks = new Map<number, Chunks>();
let frame = 0;
let started: Promise<void> | null = null;
let dataReady: Promise<void> | undefined;
let exitReady: Promise<void> | undefined;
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

function removePending(id: number) {
  frameChunks.delete(id);
  if (!frameChunks.size && frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
}

function appendHidden(id: number, chunks: Chunks | RawChunk[]) {
  if (chunks.length === 0) return;
  const listener = listeners.get(id);
  if (listener?.processHidden) {
    for (const chunk of chunks) listener.onBytes(typeof chunk === "string" ? decodeChunk(chunk) : chunk);
    return;
  }
  let list = hiddenChunks.get(id) ?? new Chunks();
  let total = hiddenBytes.get(id) ?? 0;
  for (const chunk of chunks) {
    const size = estimatedBytes(chunk);
    if (!size) continue;
    if (size > HIDDEN_BYTE_LIMIT) {
      const bytes = typeof chunk === "string" ? decodeChunk(chunk) : chunk;
      if (list.length || bytes.length > HIDDEN_BYTE_LIMIT) trimmedNoticePending.add(id);
      list = new Chunks();
      const tail = bytes.slice(-HIDDEN_BYTE_LIMIT);
      list.push(tail);
      total = tail.length;
    } else {
      list.push(chunk);
      total += size;
    }
  }
  while (total > HIDDEN_BYTE_LIMIT && list.length > 1) {
    total -= estimatedBytes(list.shift());
    trimmedNoticePending.add(id);
  }
  hiddenChunks.set(id, list);
  hiddenBytes.set(id, total);
}

function deliver(id: number, bytes: Uint8Array) {
  listeners.get(id)?.onBytes(bytes);
}

function flushFrame() {
  frame = 0;
  let budget = MAX_FRAME_BYTES;
  let remaining = MAX_FRAME_CHUNKS;
  const activeIds = [...frameChunks.keys()];
  let waiting = activeIds.length;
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
    if (budget <= 0 || remaining <= 0) break;
    // Reserve a share for each other pane. Unused capacity passes forward.
    let allowance = Math.ceil(budget / waiting);
    let reads = Math.ceil(remaining / waiting);
    waiting--;

    const parts: Uint8Array[] = [];
    if (trimmedNoticePending.delete(id)) {
      parts.push(getTrimmedNotice());
    }
    while (chunks.length > 0 && allowance > 0 && reads-- > 0) {
      remaining--;
      const next = chunks.first;
      const bytes = typeof next === "string" ? decodeChunk(next) : next;
      const take = Math.min(bytes.length, allowance);
      budget -= take;
      allowance -= take;
      if (bytes.length === take) {
        chunks.shift();
        parts.push(bytes);
      } else {
        parts.push(bytes.subarray(0, take));
        chunks.first = bytes.subarray(take);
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
  // Readiness belongs to the process, even if the screen is detached or
  // paused for selection. Never inspect replayed output a second time.
  const chunk = inspector ? decodeChunk(data) : data;
  if (typeof chunk !== "string") inspector?.(chunk);
  const selection = selections.get(id);
  if (selection) {
    selection.chunks.push(chunk);
    selection.addedBytes += estimatedBytes(chunk);
    if (selection.addedBytes >= SELECTION_BYTE_LIMIT || selection.chunks.length >= SELECTION_CHUNK_LIMIT) {
      holdTerminalOutput(id, false);
    }
    return;
  }
  if (!visibleIds.has(id)) {
    appendHidden(id, [chunk]);
    return;
  }
  const list = frameChunks.get(id) ?? new Chunks();
  list.push(chunk);
  frameChunks.set(id, list);
  scheduleFlush();
}

export function startTerminalOutput() {
  if (typeof window === "undefined") return Promise.resolve();
  if (started) return started;
  // A partially successful startup must not duplicate the working listener
  // or permanently reject every subsequent PTY open.
  dataReady ??= listen<TerminalChunk>("terminal-data", (event) => {
    enqueue(event.payload.id, event.payload.data);
  }).then(() => undefined, error => {
    dataReady = undefined;
    throw error;
  });
  exitReady ??= listen<TerminalExit>("terminal-exit", (event) => {
    const listener = exitListeners.get(event.payload.id);
    if (listener) listener(event.payload.code ?? null);
    else {
      expireUnclaimed(event.payload.id);
      earlyExits.set(event.payload.id, event.payload.code ?? null);
    }
  }).then(() => undefined, error => {
    exitReady = undefined;
    throw error;
  });
  started = Promise.all([dataReady, exitReady]).then(() => undefined, error => {
    started = null;
    throw error;
  });
  return started;
}

function ensure() {
  if (!started) void startTerminalOutput().catch(error => console.error("Terminal listener startup failed", error));
}

/** One shared `terminal-data` listener. Output for an unknown id waits until that terminal subscribes. */
export function subscribeTerminalOutput(
  id: number,
  onBytes: Listener,
  options?: { visible?: boolean; onInspect?: Inspector; processHidden?: boolean },
) {
  ensure();
  listeners.set(id, { onBytes, processHidden: options?.processHidden });
  if (exitListeners.has(id)) cancelExpiry(id);
  if (options?.onInspect) inspectors.set(id, options.onInspect);
  const isVisible = options?.visible ?? true;
  setTerminalVisible(id, isVisible);

  const queued = early.get(id);
  if (queued) {
    early.delete(id);
    for (const data of queued) enqueue(id, data);
  }
  return () => {
    if (listeners.get(id)?.onBytes === onBytes) {
      setTerminalVisible(id, false);
      listeners.delete(id);
    }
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
    if (selections.has(id)) return;
    const backlog = hiddenChunks.get(id);
    if (backlog && backlog.length > 0) {
      hiddenChunks.delete(id);
      hiddenBytes.delete(id);
      frameChunks.set(id, backlog);
      scheduleFlush();
    }
  } else {
    visibleIds.delete(id);
    holdTerminalOutput(id, false);
    const pending = frameChunks.get(id);
    if (pending && pending.length > 0) {
      removePending(id);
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
  selections.delete(id);
  hiddenChunks.delete(id);
  hiddenBytes.delete(id);
  trimmedNoticePending.delete(id);
  removePending(id);
  visibleIds.delete(id);
}

/**
 * Pause writes during selection. Resume on release or when the pause budget
 * fills, preserving any earlier frame backlog ahead of the new bytes.
 */
export function holdTerminalOutput(id: number, hold: boolean) {
  if (id <= 0) return;
  if (hold) {
    if (!visibleIds.has(id) || selections.has(id)) return;
    const pending = frameChunks.get(id);
    if (pending && pending.length >= SELECTION_CHUNK_LIMIT) return;
    if (pending) removePending(id);
    selections.set(id, { chunks: pending ?? new Chunks(), addedBytes: 0 });
    return;
  }
  const selection = selections.get(id);
  if (!selection) return;
  selections.delete(id);
  const { chunks } = selection;
  if (!chunks.length) return;
  if (visibleIds.has(id)) {
    frameChunks.set(id, chunks);
    scheduleFlush();
  } else {
    appendHidden(id, chunks);
  }
}
