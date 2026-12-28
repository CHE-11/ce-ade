import { Maximize2 } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { PreviewDialog } from "../Agent/AttachmentPreviewButton";

export function KnowledgeMediaPreviewButton({ id, label, src, video, onOpen, inline }: {
  id: string;
  label: string;
  src: string;
  video: boolean;
  onOpen?: () => void;
  inline?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const title = video ? "Preview video" : "Preview image";
  return (
    <>
      <button
        id={id}
        type="button"
        title={title}
        aria-label={title + " " + label}
        aria-haspopup="dialog"
        className={cn(
          "absolute top-1 left-1 flex size-6 items-center justify-center rounded bg-zinc-900 text-zinc-100 shadow-sm ring-1 ring-zinc-700 hover:bg-zinc-700 focus-visible:outline-2 focus-visible:outline-sky-400",
          inline && "opacity-0 group-hover/image:opacity-100 group-focus-within/image:opacity-100",
        )}
        onClick={() => {
          onOpen?.();
          setOpen(true);
        }}
      >
        <Maximize2 id={id + "-icon"} size={14} aria-hidden="true" />
      </button>
      {open && createPortal(
        <PreviewDialog id={id + "-dialog"} name={label} onClose={() => setOpen(false)}>
          <div id={id + "-stage"} className="flex min-h-0 flex-1 items-center justify-center p-3">
            {video
              ? <video id={id + "-video"} src={src} aria-label={label} controls className="size-full object-contain" />
              : <img id={id + "-image"} src={src} alt={label} className="max-h-full max-w-full object-contain" />}
          </div>
        </PreviewDialog>, document.body,
      )}
    </>
  );
}
