// Images on their way to a chat on another computer. They upload while the message is being written.
import { create } from "zustand";
import type { Daemon } from "../../../../../companion/src/lib/daemon";
import { readPiece, stage } from "./transfers";

export type Picture = { id: string; name: string; preview: string; upload?: string; error?: string };
const SIZE = 20 * 1024 * 1024;
const COUNT = 10;
const TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const PICTURE_TYPES = TYPES.join(",");
const running = new Map<string, AbortController>();

/** By chat, so switching tabs keeps them. */
export const usePictures = create<Record<string, Picture[]>>(() => ({}));
const change = (chat: string, next: (rows: Picture[]) => Picture[]) =>
  usePictures.setState(all => ({ [chat]: next(all[chat] ?? []) }));

/** Returns why some of the files were left out. */
export function addPictures(chat: string, client: Pick<Daemon, "call">, files: File[]) {
  const problems = new Set<string>();
  for (const file of files) {
    if (!TYPES.includes(file.type)) { problems.add("Attach PNG, JPEG, GIF or WebP images."); continue; }
    if (file.size > SIZE) { problems.add("Choose images up to 20 MB."); continue; }
    if ((usePictures.getState()[chat]?.length ?? 0) >= COUNT) { problems.add("Attach up to 10 images."); break; }
    const id = crypto.randomUUID();
    const abort = new AbortController();
    running.set(id, abort);
    change(chat, rows => [...rows, { id, name: file.name || "Pasted image", preview: URL.createObjectURL(file) }]);
    const update = (part: Partial<Picture>) => change(chat, rows => rows.map(row => row.id === id ? { ...row, ...part } : row));
    void stage(client, offset => readPiece(file, offset), file.size, abort.signal)
      .then(upload => update({ upload }))
      .catch(error => update({ error: error instanceof Error ? error.message : "Could not upload this image." }))
      .finally(() => running.delete(id));
  }
  return [...problems].join(" ");
}

export function removePicture(chat: string, client: Pick<Daemon, "call">, picture: Picture) {
  running.get(picture.id)?.abort();
  URL.revokeObjectURL(picture.preview);
  if (picture.upload) void client.call("upload", { upload: picture.upload, offset: 0 }).catch(() => undefined);
  change(chat, rows => rows.filter(row => row.id !== picture.id));
}

/** The message took them along. */
export function clearPictures(chat: string, sent: Picture[]) {
  sent.forEach(picture => URL.revokeObjectURL(picture.preview));
  change(chat, rows => rows.filter(row => !sent.some(picture => picture.id === row.id)));
}

/** A chat that continues on another provider keeps the images. */
export function movePictures(from: string, to: string) {
  const rows = usePictures.getState()[from];
  if (rows?.length) usePictures.setState({ [from]: [], [to]: rows });
}
