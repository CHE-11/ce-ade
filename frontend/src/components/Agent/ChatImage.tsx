import { ImageOff } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { chatImageFile } from "../../lib/chat-images";
import { cn } from "../../lib/cn";
import { messageOf } from "../../lib/tree";
import { readBinaryFile } from "../../lib/workbench-client";
import { PreviewDialog } from "./AttachmentPreviewButton";

/** An image on this computer that a reply shows, such as a screenshot. The webview cannot load `file:` itself. */
export function ChatImage({ src, alt, project, small = false }: { src: string; alt?: string; project: string | null; small?: boolean }) {
  const id = `chat-image-${useId()}`;
  const file = useMemo(() => chatImageFile(src, project), [src, project]);
  const [loaded, setLoaded] = useState<{ file: typeof file; source?: string; error?: string }>();
  const [open, setOpen] = useState(false);
  const current = loaded?.file === file ? loaded : undefined;

  useEffect(() => {
    if (!file) return;
    let active = true;
    void readBinaryFile(file.root, file.path).then((data) => {
      if (active) setLoaded({ file, source: `data:${data.mime};base64,${data.base64}` });
    }).catch((caught) => {
      if (active) setLoaded({ file, error: messageOf(caught) });
    });
    return () => { active = false; };
  }, [file]);

  if (!file || current?.error) {
    return (
      <span id={id} title={current?.error ?? src} className="inline-flex max-w-full items-center gap-1.5 rounded border border-zinc-800 px-2 py-1 text-xs text-zinc-400">
        <ImageOff id={`${id}-icon`} size={12} aria-hidden="true" className="shrink-0" />
        Image unavailable
      </span>
    );
  }

  // Some tools name a screenshot after its hash, which tells the reader nothing.
  const label = alt?.trim() || (/^[\da-f]{64}\./.test(file.name) ? "Image" : file.name);
  return (
    <>
      {/* The height is fixed, so the chat does not move when the file arrives. */}
      <button id={id} type="button" disabled={!current} aria-busy={!current} aria-haspopup="dialog" aria-label={label === "Image" ? "Open image" : `Open image ${label}`} title="Open image"
        onClick={() => setOpen(true)}
        className={cn(
          "inline-flex max-w-full items-center justify-center overflow-hidden rounded-md border border-zinc-800 bg-zinc-950 align-top hover:border-zinc-600 focus-visible:outline-2 focus-visible:outline-sky-400",
          small ? "h-24 min-w-16" : "h-60 min-w-32",
        )}>
        {current?.source ? (
          <img id={`${id}-image`} src={current.source} alt={label} draggable={false} className="h-full min-w-0 max-w-full object-scale-down"
            onError={() => setLoaded({ file, error: "This image could not be displayed." })} />
        ) : null}
      </button>
      {open && current?.source ? createPortal(
        <PreviewDialog id={`${id}-dialog`} name={label} onClose={() => setOpen(false)}>
          <div id={`${id}-stage`} className="flex min-h-0 flex-1 items-center justify-center p-3">
            <img id={`${id}-full`} src={current.source} alt={label} className="max-h-full max-w-full object-contain" />
          </div>
        </PreviewDialog>, document.body,
      ) : null}
    </>
  );
}
