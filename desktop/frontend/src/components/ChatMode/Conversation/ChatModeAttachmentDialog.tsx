import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AiChatAttachment } from "../../../../../types/git";
import { chatModeRequest, listDirectory } from "@/lib/git-client";
import { fileName, isImagePath } from "@/lib/paths";
import { fileReferenceLabel } from "@/lib/api-chat-project-files";
import { useProjects } from "@/lib/stores/projects";
import { messageOf } from "@/lib/tree";
import { readBinaryFile, readTextFile } from "@/lib/workbench-client";

type Source = { item: AiChatAttachment; project: string | null; chatFolder?: string };
type Preview = { text: string } | { image: string } | { error: string };

async function loadPreview({ item, project, chatFolder }: Source): Promise<Preview> {
  if (item.selection != null) return { text: item.selection };
  if (chatFolder && project) {
    const name = item.path;
    return !item.folder && /\.(png|jpe?g|gif|webp|bmp|avif|ico|heic|heif)$/i.test(name)
      ? { image: await chatModeRequest(chatFolder, { kind: "previewImage", project, name }) }
      : { text: await chatModeRequest(chatFolder, { kind: "readFile", project, name }) };
  }
  const path = item.absolute ? fileName(item.path) : item.path;
  const root = item.absolute ? item.path.slice(0, -path.length) : project;
  if (!root) return { error: "No project is available for this attachment." };
  if (item.folder) {
    const entries = await listDirectory(root, path);
    return { text: entries.map(entry => entry.name + (entry.kind === "folder" ? "/" : "")).join("\n") };
  }
  if (isImagePath(path)) {
    const file = await readBinaryFile(root, path);
    return { image: `data:${file.mime};base64,${file.base64}` };
  }
  const file = await readTextFile(root, path);
  if (file.tooLarge) return { error: "This file is too large to preview." };
  if (file.binary) return { error: "Preview unavailable for this file type." };
  return { text: file.text };
}

export function ChatModeAttachmentDialog({ id, item, project, chatFolder, onClose }: Source & {
  id: string;
  onClose: () => void;
}) {
  const label = fileReferenceLabel(item.path, useProjects.getState().projects);
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let active = true;
    loadPreview({ item, project, chatFolder }).then(
      result => { if (active) setPreview(result); },
      error => { if (active) setPreview({ error: messageOf(error) }); },
    );
    return () => { active = false; };
  }, [item, project, chatFolder]);

  return createPortal(
    <dialog
      id={id}
      ref={dialog}
      data-covers-browser=""
      aria-labelledby={`${id}-title`}
      onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      className="m-auto w-[min(90vw,52rem)] overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-100 shadow-2xl backdrop:bg-black/60"
    >
      <div id={`${id}-panel`} className="flex max-h-[80vh] flex-col">
        <div id={`${id}-header`} className="flex items-center justify-between gap-3 border-b border-zinc-800 px-4 py-3">
          <h2 id={`${id}-title`} className="truncate text-sm font-semibold" title={label}>
            {item.selection != null ? "Selection · " : ""}{label}
          </h2>
          <button id={`${id}-close`} type="button" aria-label="Close preview" onClick={onClose}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white">
            <X id={`${id}-close-icon`} size={16} />
          </button>
        </div>
        <div id={`${id}-body`} className="overflow-auto bg-zinc-950 p-4 text-sm text-zinc-300 select-text">
          {!preview ? <p id={`${id}-loading`} role="status">Loading preview…</p>
            : "error" in preview ? <p id={`${id}-error`} role="alert">{preview.error}</p>
            : "image" in preview ? (
              <img id={`${id}-image`} src={preview.image} alt={fileName(item.path)}
                onError={() => setPreview({ error: "Could not display this image." })}
                className="mx-auto max-h-[65vh] object-contain" />
            ) : <pre id={`${id}-text`} className="text-xs leading-5 whitespace-pre-wrap break-words">
              {preview.text || (item.folder ? "Empty folder" : "Empty file")}
            </pre>}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
