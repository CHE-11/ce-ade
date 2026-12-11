import { listen } from "@tauri-apps/api/event";
import type { TerminalChunk } from "../../../types/workbench";

type Listener = (bytes: Uint8Array) => void;

const listeners = new Map<number, Listener>();
const early = new Map<number, Uint8Array[]>();
const held = new Set<number>();
const heldChunks = new Map<number, Uint8Array[]>();
const frameChunks = new Map<number, Uint8Array[]>();
let frame = 0;
let started: Promise<void> | null = null;

function decodeChunk(data: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function deliver(id: number, bytes: Uint8Array) {
  listeners.get(id)?.(bytes);
}

function flushFrame() {
  frame = 0;
  for (const [id, chunks] of frameChunks) {
    frameChunks.delete(id);
    if (chunks.length === 1) deliver(id, chunks[0]);
    else {
      let length = 0;
      for (const chunk of chunks) length += chunk.length;
      const merged = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      deliver(id, merged);
    }
  }
}

function enqueue(id: number, bytes: Uint8Array) {
  if (!listeners.has(id)) {
    const list = early.get(id) ?? [];
    list.push(bytes);
    if (list.length > 200) list.shift();
    early.set(id, list);
    return;
  }
  if (held.has(id)) {
    const list = heldChunks.get(id) ?? [];
    list.push(bytes);
    heldChunks.set(id, list);
    return;
  }
  const list = frameChunks.get(id) ?? [];
  list.push(bytes);
  frameChunks.set(id, list);
  if (!frame) frame = requestAnimationFrame(flushFrame);
}

export function startTerminalOutput() {
  if (typeof window === "undefined") return Promise.resolve();
  started ??= listen<TerminalChunk>("terminal-data", (event) => {
    enqueue(event.payload.id, decodeChunk(event.payload.data));
  }).then(() => undefined);
  return started;
}

function ensure() {
  void startTerminalOutput();
}

/** One shared `terminal-data` listener. Output for an unknown id waits until that terminal subscribes. */
export function subscribeTerminalOutput(id: number, onBytes: Listener) {
  ensure();
  listeners.set(id, onBytes);
  const queued = early.get(id);
  if (queued) {
    early.delete(id);
    for (const chunk of queued) onBytes(chunk);
  }
  return () => {
    if (listeners.get(id) === onBytes) listeners.delete(id);
  };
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
  const list = frameChunks.get(id) ?? [];
  list.push(...chunks);
  frameChunks.set(id, list);
  if (!frame) frame = requestAnimationFrame(flushFrame);
}
