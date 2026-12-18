import { chatModeRequest } from "./git-client";

const MAX_BYTES = 20 * 1024 * 1024;

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error ?? new Error("Cannot read the pasted file."));
    reader.readAsDataURL(file);
  });
}

// Clipboard screenshots can arrive without a filename or extension.
export function pastedName(file: File) {
  const name = file.name.trim();
  if (!file.type.startsWith("image/")) return name || "attachment";
  const extension = file.type.slice(6).split("+")[0].replace(/[^a-z0-9]/gi, "") || "png";
  return /\.[a-z0-9]+$/i.test(name) ? name : `${name || "image"}.${extension}`;
}

export async function importChatFiles(folder: string, project: string, files: File[], attach: (path: string) => void) {
  if (!files.length) {
    // WebView2 may expose an Explorer copy only through the native clipboard.
    const paths = await chatModeRequest(folder, { kind: "pasteFiles", project });
    paths.forEach(attach);
    return paths.length;
  }
  for (const file of files) {
    if (file.size > MAX_BYTES) throw new Error(`${file.name} exceeds the 20 MB attachment limit.`);
    const path = await chatModeRequest(folder, {
      kind: "importFile", project, name: pastedName(file), data: await readBase64(file),
    });
    attach(path);
  }
  return files.length;
}
