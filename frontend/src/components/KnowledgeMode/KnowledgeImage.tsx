import { createContext, useContext, useEffect, useRef, useState, type ComponentProps } from "react";
import { Scaling, X } from "lucide-react";
import type { ExtraProps } from "react-markdown";
import { cn } from "@/lib/cn";
import { imageSourceOffset, imageToken, vaultImagePath } from "@/lib/knowledge-images";
import { mediaInfo } from "@/lib/media-types";
import { fileName, joinPath } from "@/lib/paths";
import { readBinaryFile } from "@/lib/workbench-client";
import { VaultFiles } from "./VaultFiles";
import { KnowledgeMediaPreviewButton } from "./KnowledgeMediaPreviewButton";

export type EditImage = (start: number, end: number, replacement: string) => void;

export const ImageDocument = createContext<{
  id: string;
  from: string;
  markdown: string;
  original: string;
  offset: number;
  edit?: EditImage;
  open: (path: string) => void;
} | null>(null);

export function KnowledgeImage({ node, src, alt, title }: ComponentProps<"img"> & ExtraProps) {
  const doc = useContext(ImageDocument)!;
  const files = useContext(VaultFiles);
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  const raw = start !== undefined && end !== undefined ? doc.markdown.slice(start, end) : "";
  const token = imageToken(raw);
  const path = vaultImagePath(doc.from, token?.target ?? src ?? "", !!token?.target, files.paths);
  const media = mediaInfo(path ?? src?.split(/[?#]/, 1)[0] ?? "");
  const video = media?.kind === "video";
  const id = doc.id + "-image-" + start;
  const [loaded, setLoaded] = useState<{ path: string; root: string; src?: string; error?: string }>();
  const [width, setWidth] = useState<number>();
  const drag = useRef<{ x: number; width: number } | null>(null);
  const frame = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!path || !files.root) return;
    let current = true;
    const root = files.root;
    void readBinaryFile(root, path).then(data => {
      if (current) setLoaded({ path, root, src: "data:" + (media?.mime ?? data.mime) + ";base64," + data.base64 });
    }).catch(reason => {
      if (current) setLoaded({ path, root, error: String(reason) });
    });
    return () => { current = false; };
  }, [files.root, path, media]);

  const local = loaded && loaded.path === path && loaded.root === files.root ? loaded : undefined;
  const url = path ? local?.src : !token?.target ? src : undefined;
  const label = token?.alt || (path ? fileName(path) : alt || (video ? "Video" : "Image"));
  const offset = token && start !== undefined ? imageSourceOffset(doc.original, doc.markdown, raw, start) : -1;
  const edit = offset >= 0 ? doc.edit : undefined;
  const replace = (value: string) => {
    if (raw !== value) edit?.(doc.offset + offset, doc.offset + offset + raw.length, value);
  };
  const resize = (px: number) => Math.round(Math.max(32, Math.min(px, frame.current?.parentElement?.clientWidth || px)));
  const failed = () => {
    if (path) setLoaded({ path, root: files.root, error: "Could not display " + path });
  };
  const content = url ? video ? (
    <video id={id + "-content"} src={url} aria-label={label} title={title} muted preload="metadata"
      className="block h-auto w-full max-w-full" onError={failed} />
  ) : (
    <img
      id={id + "-content"}
      src={url}
      alt={label}
      title={title}
      draggable={false}
      className="block h-auto w-full max-w-full"
      onError={failed}
    />
  ) : (
    <span id={id + "-status"} title={local?.error} className="block break-all text-xs text-zinc-400">
      {local?.error || !path ? (video ? "Video unavailable" : "Image unavailable") : (video ? "Loading video…" : "Loading image…")} {label}
    </span>
  );
  const control = "absolute hidden size-6 items-center justify-center rounded bg-zinc-900 text-zinc-100 shadow-sm ring-1 ring-zinc-700 group-focus-within/image:flex hover:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-sky-400";
  return (
    <span
      id={id}
      ref={frame}
      data-knowledge-image=""
      style={{ width: width ?? token?.width }}
      className={cn("group/image relative inline-block max-w-full align-middle select-none", edit && "rounded-sm focus-within:ring-2 focus-within:ring-sky-500")}
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        if (!edit || event.nativeEvent.isComposing) return;
        if (event.key === "Backspace" || event.key === "Delete") {
          event.preventDefault();
          event.stopPropagation();
          replace("");
        } else if (event.key === "Escape") {
          event.preventDefault();
          frame.current?.closest<HTMLElement>("[data-live-note]")?.focus({ preventScroll: true });
        }
      }}
    >
      {edit || path ? (
        <button
          id={id + "-select"}
          type="button"
          aria-label={(edit ? "Select " : "Open ") + label}
          title={edit ? "Select to resize or remove from note" : path ?? label}
          className="block w-full max-w-full cursor-pointer text-left outline-hidden focus-visible:ring-2 focus-visible:ring-sky-500"
          onClick={event => {
            if (edit) event.currentTarget.focus({ preventScroll: true });
            else if (path) doc.open(joinPath(files.root, path));
          }}
        >{content}</button>
      ) : content}
      {url && <KnowledgeMediaPreviewButton id={id + "-preview"} label={label} src={url} video={video} inline />}
      {edit && token && <>
        <button
          id={id + "-remove"}
          type="button"
          title="Remove from note (Delete)"
          aria-label={"Remove " + label + " from note"}
          className={cn(control, "top-1 right-1")}
          onClick={() => replace("")}
        >
          <X id={id + "-remove-icon"} size={14} />
        </button>
        {url && <button
          id={id + "-resize"}
          type="button"
          aria-label={"Resize " + label}
          title="Drag to resize or use Left and Right arrows. Double-click to fit."
          className={cn(control, "right-1 bottom-1 cursor-ew-resize touch-none")}
          onPointerDown={event => {
            if (event.button !== 0 || !frame.current) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { x: event.clientX, width: frame.current.getBoundingClientRect().width };
          }}
          onPointerMove={event => {
            if (drag.current) setWidth(resize(drag.current.width + event.clientX - drag.current.x));
          }}
          onPointerUp={event => {
            const initial = drag.current;
            drag.current = null;
            setWidth(undefined);
            if (initial && initial.x !== event.clientX) replace(token.resize(resize(initial.width + event.clientX - initial.x)));
          }}
          onLostPointerCapture={() => { drag.current = null; setWidth(undefined); }}
          onKeyDown={event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            replace(token.resize(resize((frame.current?.offsetWidth ?? 0) + (event.key === "ArrowLeft" ? -16 : 16))));
          }}
          onDoubleClick={() => replace(token.resize(null))}
        >
          <Scaling id={id + "-resize-icon"} size={14} />
        </button>}
      </>}
    </span>
  );
}
