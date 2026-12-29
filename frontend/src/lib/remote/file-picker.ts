import { open } from "@tauri-apps/plugin-dialog";

export function bytes(n: number) {
  return n < 1024 ? n + " B" : n < 1048576 ? Math.ceil(n / 1024) + " KiB" : (n / 1048576).toFixed(1) + " MiB";
}
export async function pickFiles(folder: boolean) {
  const result = await open({ directory: folder, multiple: true });
  return result ?? [];
}
