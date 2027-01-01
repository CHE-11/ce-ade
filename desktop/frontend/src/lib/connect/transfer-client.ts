// This computer's half of a file transfer. The bytes travel through the paired session.
import { invoke } from "../performance/ipc";

export type LocalFile = { source: string; path: string; folder: boolean; size: number };

/** Lists files and folders with everything in them. Protected names and links are only counted. */
export function transferScan(paths: string[]) {
  return invoke<{ files: LocalFile[]; skipped: number }>("transfer_scan", { paths });
}

export function transferDigest(path: string) {
  return invoke<string>("transfer_digest", { path });
}

export function transferRead(path: string, offset: number) {
  return invoke<string>("transfer_read", { path, offset });
}

export function transferFreeName(folder: string, name: string) {
  return invoke<string>("transfer_free_name", { folder, name });
}

export function transferFolder(folder: string, path: string) {
  return invoke<void>("transfer_folder", { folder, path });
}

export function transferWrite(folder: string, id: string, offset: number, data: string) {
  return invoke<void>("transfer_write", { folder, id, offset, data });
}

export function transferFinish(folder: string, id: string, path: string, size: number) {
  return invoke<void>("transfer_finish", { folder, id, path, size });
}

export function transferDiscard(folder: string, id: string) {
  return invoke<void>("transfer_discard", { folder, id });
}
