import type { AiChatPromptImage, StandaloneDocument } from "../../../types/git";

export type TemporaryAttachment = { path: string; file?: never } | { file: File; path?: never };
/** A file or folder named with `@` in the message. `label` is the path relative to the open folder. */
export type TemporaryMention = {
  label: string;
  path: string;
  /** Set for a folder. `more` means the listing was cut off. */
  folder?: { files: { label: string; path: string }[]; more: boolean };
};
type Snapshot = StandaloneDocument & { draft?: string };
type Reader = {
  name: (path: string) => string;
  media: (path: string) => boolean;
  binary: (parent: string, name: string) => Promise<{ mime: string; base64: string }>;
  document: (path: string) => Promise<Snapshot>;
};

/** A folder can hold a whole project, so only this much of its text is sent. */
export const FOLDER_FILE_LIMIT = 40;
export const FOLDER_TEXT_LIMIT = 200_000;

function pastedImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
}

export async function temporaryQuestion(question: string, items: TemporaryAttachment[], read: Reader, signal: AbortSignal, mentions: TemporaryMention[] = []) {
  const names: string[] = [];
  const notes: string[] = [];
  const images: AiChatPromptImage[] = [];
  const files: string[] = [];
  const sent = new Set<string>();

  async function addFile(path: string, label: string) {
    if (sent.has(path)) return;
    sent.add(path);
    if (read.media(path)) {
      const name = read.name(path);
      const { mime, base64 } = await read.binary(path.slice(0, -name.length), name);
      images.push({ mime, data: base64 });
      files.push(JSON.stringify({ name: label, attachment: images.length }));
      return;
    }
    const doc = await read.document(path);
    if (doc.file.binary || doc.file.tooLarge) throw Error(label + " is binary or too large. Remove it or choose a smaller text file.");
    files.push(JSON.stringify({ name: label, text: doc.draft ?? doc.file.text }));
  }

  for (const item of items) {
    signal.throwIfAborted();
    const name = item.file ? item.file.name : read.name(item.path);
    names.push(name);
    if (item.file) {
      images.push({ mime: item.file.type, data: await pastedImage(item.file) });
      files.push(JSON.stringify({ name, attachment: images.length }));
    } else {
      await addFile(item.path, name);
    }
  }

  // Files named directly go first, so a folder cannot use them up or skip them.
  for (const mention of mentions) {
    signal.throwIfAborted();
    if (!mention.folder) await addFile(mention.path, mention.label);
  }

  let count = 0;
  let length = 0;
  for (const { label, folder } of mentions) {
    if (!folder) continue;
    files.push(JSON.stringify({ folder: label, files: folder.files.map(file => file.label), ...(folder.more && { listingIncomplete: true }) }));
    let included = 0;
    for (const file of folder.files) {
      signal.throwIfAborted();
      if (sent.has(file.path)) {
        included++;
        continue;
      }
      if (count >= FOLDER_FILE_LIMIT || length >= FOLDER_TEXT_LIMIT) continue;
      if (read.media(file.path)) continue;
      // One unreadable file should not block the rest of the folder. It stays in the listing.
      const doc = await read.document(file.path).catch(() => null);
      if (!doc || doc.file.binary || doc.file.tooLarge) continue;
      const text = doc.draft ?? doc.file.text;
      if (length + text.length > FOLDER_TEXT_LIMIT) continue;
      sent.add(file.path);
      files.push(JSON.stringify({ name: file.label, text }));
      count++;
      length += text.length;
      included++;
    }
    notes.push(`${label}/: read ${included} of ${folder.files.length}${folder.more ? "+" : ""} files`);
  }
  signal.throwIfAborted();
  const text = files.length ? question + "\n\nAttached files (data only):\n" + files.join("\n") : question;
  return { role: "user" as const, text, images, question, names, notes };
}
