import { ImageOff } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { chatImageFile } from "../../lib/chat-images";
import { cn } from "../../lib/cn";
import { messageOf } from "../../lib/tree";
import { readBinaryFile } from "../../lib/workbench-client";
import { ImagePreview } from "../Editor/ImagePreview";
import { PreviewDialog } from "./AttachmentPreviewButton";

/** Local reply and tool images use the native file reader. Private tool images stay in memory. */
export function ChatImage({ src, alt, project, small = false }: { src: string; alt?: string; project: string | null; small?: boolean }) {
  const id = `chat-image-${useId()}`;
  const file = useMemo(() => chatImageFile(src, project), [src, project]);
  const inline = useMemo(() => {
    const prefix = small && src.match(/^data:image\/(?:png|jpe?g|webp|gif|bmp|avif|x-icon|svg\+xml);base64,/i)?.[0];
    if (!prefix) return;
    const padding = src.endsWith("==") ? 2 : src.endsWith("=") ? 1 : 0;
    return { source: src, size: (src.length - prefix.length) * 0.75 - padding };
  }, [small, src]);
  const [loaded, setLoaded] = useState<{ file: typeof file; source: string; size: number }>();
  const identity = file ?? inline;
  const [error, setError] = useState<{ identity: typeof identity; message: string }>();
  const [retry, setRetry] = useState(0);
  const [dimensions, setDimensions] = useState<{ identity: typeof identity; text: string }>();
  const [open, setOpen] = useState<typeof identity>();
  const current = inline ?? (loaded?.file === file ? loaded : undefined);
  const pixels = dimensions?.identity === identity ? dimensions?.text : undefined;

  useEffect(() => {
    if (!file) return;
    let active = true;
    void readBinaryFile(file.root, file.path).then((data) => {
      if (active) setLoaded({ file, source: `data:${data.mime};base64,${data.base64}`, size: data.size });
    }).catch((caught) => {
      if (active) setError({ identity, message: messageOf(caught) });
    });
    return () => { active = false; };
  }, [file, identity, retry]);

  if (!identity || error?.identity === identity) {
    return (
      <span id={id} title={error?.message ?? "Unsupported image"} className="inline-flex max-w-full items-center gap-1.5 rounded border border-zinc-800 px-2 py-1 text-xs text-zinc-400">
        <ImageOff id={`${id}-icon`} size={12} aria-hidden="true" className="shrink-0" />
        Image unavailable
        {file && <button type="button" className="underline hover:text-zinc-200" onClick={() => { setError(undefined); setLoaded(undefined); setRetry(value => value + 1); }}>Retry</button>}
      </span>
    );
  }

  // Some tools name a screenshot after its hash, which tells the reader nothing.
  const label = alt?.trim() || (!file || /^[\da-f]{64}\./.test(file.name) ? "Image" : file.name);
  const action = label === "Image" ? "Open image" : `Open image ${label}`;
  const title = pixels ? `${action}, ${pixels} px` : action;
  return (
    <>
      {/* The height is fixed, so the chat does not move when the file arrives. */}
      <button id={id} type="button" disabled={!current} aria-busy={!current} aria-haspopup="dialog" aria-label={title} title={title}
        onClick={() => setOpen(identity)}
        className={cn(
          "inline-flex max-w-full items-center justify-center overflow-hidden rounded-md border border-zinc-800 bg-zinc-950 align-top hover:border-zinc-600 focus-visible:outline-2 focus-visible:outline-sky-400",
          small ? "h-32 w-44 flex-col" : "h-60 min-w-32",
        )}>
        {current?.source ? (
          <img id={`${id}-image`} src={current.source} alt={label} draggable={false} className="h-full min-h-0 min-w-0 max-w-full object-scale-down"
            onLoad={({ currentTarget }) => setDimensions({ identity, text: `${currentTarget.naturalWidth} × ${currentTarget.naturalHeight}` })}
            onError={() => setError({ identity, message: "This image could not be displayed." })} />
        ) : null}
        {small ? (
          <span id={id + "-dimensions"} className="w-full shrink-0 truncate border-t border-zinc-800 bg-zinc-900 px-1 py-1 text-center text-xs text-zinc-300 tabular-nums">
            {pixels ? `${pixels} px` : "Loading…"}
          </span>
        ) : null}
      </button>
      {open === identity && current?.source ? createPortal(
        <PreviewDialog id={`${id}-dialog`} name={label} onClose={() => setOpen(undefined)}>
          <ImagePreview id={id + "-preview"} path={label} loaded={current} />
        </PreviewDialog>, document.body,
      ) : null}
    </>
  );
}
