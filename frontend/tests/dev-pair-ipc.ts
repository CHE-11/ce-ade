// Stands in for the native bridge. Every Connect request reaches a real daemon in the test profile.
import { invoke as native } from "../node_modules/@tauri-apps/api/core.js";
export * from "../node_modules/@tauri-apps/api/core.js";

type Reply = { id?: number; result?: unknown; error?: string; share?: Record<string, unknown> };
const calls = new Map<number, { resolve: (value: unknown) => void; reject: (error: string) => void }>();
let socket: WebSocket, last = 0;

/** What the other window's test said. */
export const shared: Record<string, unknown> = {};
export const share = (values: Record<string, unknown>) => socket.send(JSON.stringify({ share: values }));

export async function openBridge(port: number, key: string) {
  socket = new WebSocket("ws://127.0.0.1:" + port, "pair-" + key);
  socket.onmessage = event => {
    const { id, result, error, share } = JSON.parse(event.data) as Reply;
    if (share) return void Object.assign(shared, share);
    const call = calls.get(id!);
    calls.delete(id!);
    if (error) call?.reject(error);
    else call?.resolve(result);
  };
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(Error("No test bridge on port " + port + ".")); });
}

export const invoke: typeof native = <T>(...args: Parameters<typeof native>) => {
  if (args[0] !== "connect") return native<T>(...args);
  return new Promise<T>((resolve, reject) => {
    const id = ++last;
    calls.set(id, { resolve: value => resolve(value as T), reject });
    socket.send(JSON.stringify({ id, request: (args[1] as { request: unknown }).request }));
  });
};
