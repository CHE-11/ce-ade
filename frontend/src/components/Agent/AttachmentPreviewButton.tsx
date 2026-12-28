import { Eye, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AgentContext } from "../../lib/agent-context";
import { mediaInfo, type AgentMedia } from "../../lib/agent-media";
import { openChange } from "../../lib/git-client";
import { fileName, isAbsolutePath, isPdfPath } from "../../lib/paths";
import { messageOf } from "../../lib/tree";
import { readBinaryFile } from "../../lib/workbench-client";
import { PdfPreview } from "../Editor/PdfPreview";

const action = "shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-700 hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-sky-500";

export function AttachmentPreviewButton({ id, project, item }: {
  id: string;
  project: string | null;
  item: AgentContext | AgentMedia;
}) {
  const [open, setOpen] = useState(false);
  const media = "kind" in item ? item : mediaInfo(item.path);
  const name = "name" in item ? item.name : fileName(item.path);
  const basename = fileName(item.path);
  const absolute = isAbsolutePath(item.path);
  const root = absolute ? item.path.slice(0, -basename.length) : project;
  const path = absolute ? basename : item.path;
  if (!root || (!media?.kind && !isPdfPath(path))) return null;

  return (
    <>
      <button id={id} type="button" title={`Preview ${name}`} aria-label={`Preview ${name}`}
        aria-haspopup="dialog" className={action} onClick={() => setOpen(true)}>
        <Eye id={id + "-icon"} size={12} />
      </button>
      {open && createPortal(
        <PreviewDialog id={id + "-dialog"} name={name} onClose={() => setOpen(false)}>
          {media ? (
            <MediaPreview id={id} project={root} path={path} kind={media.kind} mime={media.mime}
              previewUrl={"previewUrl" in item ? item.previewUrl : null} />
          ) : (
            <PdfPreview id={id + "-pdf"} project={root} path={path} mtimeMs={0}
              onOpenExternal={() => void openChange(root, path, "default")} />
          )}
        </PreviewDialog>, document.body,
      )}
    </>
  );
}

export function PreviewDialog({ id, name, onClose, children }: {
  id: string;
  name: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  return (
    <dialog id={id} ref={dialog} data-covers-browser="" aria-labelledby={id + "-title"}
      className="m-auto h-[86vh] w-[92vw] max-w-5xl overflow-hidden rounded-lg border border-zinc-700 bg-zinc-900 p-0 text-zinc-100 shadow-2xl backdrop:bg-black/65"
      onKeyDown={event => event.stopPropagation()}
      onClose={onClose} onContextMenu={event => event.stopPropagation()} onClick={event => {
        event.stopPropagation();
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}>
      <div id={id + "-panel"} className="flex h-full flex-col">
        <div id={id + "-header"} className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
          <h2 id={id + "-title"} title={name} className="flex-1 truncate text-sm font-medium">{name}</h2>
          <button id={id + "-close"} type="button" className={action} title="Close preview (Esc)"
            aria-label="Close preview" onClick={() => dialog.current?.close()}>
            <X id={id + "-close-icon"} size={16} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function MediaPreview({ id, project, path, kind, mime, previewUrl }: {
  id: string;
  project: string;
  path: string;
  kind: AgentMedia["kind"];
  mime: string;
  previewUrl: string | null;
}) {
  const [source, setSource] = useState(previewUrl);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (previewUrl) return;
    let current = true;
    void readBinaryFile(project, path).then(file => {
      if (current) setSource(`data:${mime};base64,${file.base64}`);
    }).catch(reason => {
      if (current) setError(messageOf(reason));
    });
    return () => { current = false; };
  }, [project, path, mime, previewUrl, attempt]);

  const failed = () => setError(`This ${kind} could not be displayed.`);
  return (
    <div id={id + "-stage"} className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-auto p-3 text-sm text-zinc-400">
      {error ? (
        <>
          <p id={id + "-error"} role="alert" className="text-center break-all">{error}</p>
          <button id={id + "-retry"} type="button" className={action} onClick={() => {
            setError("");
            setSource(previewUrl);
            setAttempt(value => value + 1);
          }}>Retry</button>
        </>
      ) : !source ? (
        <p id={id + "-loading"} role="status">Loading preview…</p>
      ) : kind === "video" ? (
        <video id={id + "-video"} controls src={source} onError={failed} className="size-full object-contain" />
      ) : (
        <img id={id + "-image"} src={source} alt={fileName(path)} onError={failed} className="max-h-full max-w-full object-contain" />
      )}
    </div>
  );
}
