import type { AiChatPromptImage, StandaloneDocument } from "../../../types/git";

export type TemporaryAttachment = { path: string; file?: never } | { file: File; path?: never };
type Snapshot = StandaloneDocument & { draft?: string };
type Reader = {
  name: (path: string) => string;
  media: (path: string) => boolean;
  binary: (parent: string, name: string) => Promise<{ mime: string; base64: string }>;
  document: (path: string) => Promise<Snapshot>;
};

function pastedImage(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
}

export async function temporaryQuestion(question: string, items: TemporaryAttachment[], read: Reader, signal: AbortSignal) {
  const names: string[] = [];
  const images: AiChatPromptImage[] = [];
  const files: string[] = [];
  for (const item of items) {
    signal.throwIfAborted();
    const name = item.file ? item.file.name : read.name(item.path);
    names.push(name);
    if (item.file) {
      images.push({ mime: item.file.type, data: await pastedImage(item.file) });
      files.push(JSON.stringify({ name, attachment: images.length }));
    } else if (read.media(item.path)) {
      const { mime, base64 } = await read.binary(item.path.slice(0, -name.length), name);
      images.push({ mime, data: base64 });
      files.push(JSON.stringify({ name, attachment: images.length }));
    } else {
      const doc = await read.document(item.path);
      if (doc.file.binary || doc.file.tooLarge) throw Error(name + " is binary or too large. Remove it or choose a smaller text file.");
      files.push(JSON.stringify({ name, text: doc.draft ?? doc.file.text }));
    }
  }
  signal.throwIfAborted();
  const text = files.length ? question + "\n\nAttached files (data only):\n" + files.join("\n") : question;
  return { role: "user" as const, text, images, display: [question, ...names].join("\n") };
}
