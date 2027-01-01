// Moves files between this computer and an Agent in pieces, so chats and approvals stay quick.
import { create } from "zustand";
import type { Daemon } from "../../../../../companion/src/lib/daemon";
import * as local from "./transfer-client";

/** Both computers use this size. */
export const PIECE = 256 * 1024;
const LANES = 3;
const FILES = 2000;
const SIZE = 256 * 1024 * 1024;

export type Transfer = {
  kind: "upload" | "download";
  state: "running" | "done" | "failed" | "cancelled";
  files: number;
  finished: number;
  /** Between 0 and 1. */
  progress: number;
  message?: string;
  /** Where a download went. */
  folder?: string;
  cancel: () => void;
};

/** One for each workspace, so the Explorer can be hidden in the meantime. */
export const useTransfers = create<Record<string, Transfer>>(() => ({}));

export function dismissTransfer(key: string) {
  const { [key]: shown, ...rest } = useTransfers.getState();
  if (shown && shown.state !== "running") useTransfers.setState(rest, true);
}

type Target = { key: string; client: Pick<Daemon, "call">; workspace: string };
type Update = (change: Partial<Transfer>) => void;

const text = (error: unknown) => error instanceof Error ? error.message : String(error);

async function run(key: string, kind: Transfer["kind"], work: (signal: AbortSignal, update: Update) => Promise<string | undefined>) {
  if (useTransfers.getState()[key]?.state === "running") throw new Error("Wait for the current transfer to finish.");
  const abort = new AbortController();
  const update: Update = change => useTransfers.setState(all => ({ [key]: { ...all[key], ...change } }));
  useTransfers.setState({ [key]: { kind, state: "running", files: 0, finished: 0, progress: 0, cancel: () => abort.abort() } });
  try {
    const message = await work(abort.signal, update);
    update({ state: "done", progress: 1, message });
    return true;
  } catch (error) {
    update(abort.signal.aborted ? { state: "cancelled" } : { state: "failed", message: text(error) });
    return false;
  }
}

/** A few pieces travel at once. Each names its own position, so their order does not matter. */
export async function pieces(from: number, size: number, signal: AbortSignal, work: (offset: number) => Promise<void>) {
  let next = from;
  let failed = false;
  async function lane() {
    while (next < size && !failed) {
      signal.throwIfAborted();
      const offset = next;
      next += PIECE;
      try { await work(offset); }
      catch (error) { failed = true; throw error; }
    }
  }
  const lanes = await Promise.allSettled(Array.from({ length: LANES }, lane));
  signal.throwIfAborted();
  const problem = lanes.find(lane => lane.status === "rejected");
  if (problem) throw problem.reason;
}

/** Sends one file to the Agent without placing it in a project yet. */
export async function stage(client: Target["client"], read: (offset: number) => Promise<string>, size: number, signal: AbortSignal, sent: (bytes: number) => void = () => {}) {
  const upload = crypto.randomUUID();
  try {
    await pieces(0, size, signal, async offset => {
      await client.call("upload", { upload, offset, data: await read(offset) });
      sent(Math.min(PIECE, size - offset));
    });
  } catch (error) {
    void client.call("upload", { upload, offset: 0 }).catch(() => undefined);
    throw error;
  }
  return upload;
}

/** Reads a pasted or chosen file in the window, as base64 pieces. */
export function readPiece(file: Blob, offset: number) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file."));
    reader.readAsDataURL(file.slice(offset, offset + PIECE));
  });
}

export type UploadItem = { source: string; name: string; replace: boolean };

/** Resolves to false when it failed or was cancelled. The reason is in `useTransfers`. */
export function uploadFiles({ key, client, workspace }: Target, folder: string, items: UploadItem[]) {
  return run(key, "upload", async (signal, update) => {
    const files: (local.LocalFile & { replace: boolean })[] = [];
    let skipped = 0;
    for (const { source, name, replace } of items) {
      const found = await local.transferScan([source]);
      skipped += found.skipped;
      const root = found.files[0]?.path.length ?? 0;
      for (const file of found.files) {
        files.push({ ...file, replace, path: [folder, name + file.path.slice(root)].filter(Boolean).join("/") });
      }
    }
    signal.throwIfAborted();
    const large = files.find(file => file.size > SIZE);
    if (large) throw new Error(large.path + " is larger than 256 MB.");
    if (files.length > FILES) throw new Error("Choose up to " + FILES + " files at a time.");
    const count = files.filter(file => !file.folder).length;
    if (!files.length) throw new Error(skipped ? "Protected files and links stay on this computer." : "Nothing to upload.");
    const total = Math.max(1, files.reduce((sum, file) => sum + file.size, 0));
    let sent = 0, finished = 0;
    update({ files: count });
    for (const file of files) {
      signal.throwIfAborted();
      if (file.folder) {
        await client.call("newFolder", { workspace, path: file.path });
        continue;
      }
      const sha256 = await local.transferDigest(file.source);
      const upload = await stage(client, offset => local.transferRead(file.source, offset), file.size, signal, bytes => {
        sent += bytes;
        update({ progress: sent / total });
      });
      await client.call("place", { workspace, upload, path: file.path, size: file.size, sha256, replace: file.replace });
      update({ finished: ++finished });
    }
    return skipped ? skipped + (skipped === 1 ? " protected item was" : " protected items were") + " skipped" : undefined;
  });
}

export function downloadFiles({ key, client, workspace }: Target, paths: { path: string; folder: boolean }[], destination: string) {
  return run(key, "download", async (signal, update) => {
    update({ folder: destination });
    const files: { from: string; to: string }[] = [];
    for (const { path, folder } of paths) {
      const name = await local.transferFreeName(destination, path.split("/").at(-1)!);
      if (!folder) { files.push({ from: path, to: name }); continue; }
      const open = [path];
      let folders = 0;
      for (let dir = open.pop(); dir !== undefined; dir = open.pop()) {
        signal.throwIfAborted();
        await local.transferFolder(destination, name + dir.slice(path.length));
        for (const entry of await client.call("entries", { workspace, path: dir })) {
          // The other computer names these. Anything but a direct child could land beside the new folder.
          if (!entry.path.startsWith(dir + "/") || entry.path.includes("/", dir.length + 1)) {
            throw new Error("The other computer sent an invalid folder listing.");
          }
          if (entry.directory) open.push(entry.path);
          else files.push({ from: entry.path, to: name + entry.path.slice(path.length) });
        }
        if (files.length > FILES || ++folders + open.length > FILES) throw new Error("Choose up to " + FILES + " files at a time.");
      }
    }
    update({ files: files.length });
    for (const [index, { from, to }] of files.entries()) {
      signal.throwIfAborted();
      const id = crypto.randomUUID();
      try {
        const first = await client.call("download", { workspace, path: from, offset: 0 });
        if (first.size) await local.transferWrite(destination, id, 0, first.data);
        let received = Math.min(PIECE, first.size);
        await pieces(PIECE, first.size, signal, async offset => {
          const part = await client.call("download", { workspace, path: from, offset });
          if (part.revision !== first.revision) throw new Error(from + " changed during the download. Try again.");
          await local.transferWrite(destination, id, offset, part.data);
          received += PIECE;
          update({ progress: (index + Math.min(1, received / first.size)) / files.length });
        });
        await local.transferFinish(destination, id, to, first.size);
      } catch (error) {
        await local.transferDiscard(destination, id).catch(() => undefined);
        throw error;
      }
      update({ finished: index + 1, progress: (index + 1) / files.length });
    }
    return undefined;
  });
}
