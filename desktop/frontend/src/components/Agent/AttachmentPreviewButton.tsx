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

export type PreviewMedia = Pick<AgentMedia, "name" | "kind" | "previewUrl"> & Partial<Pick<AgentMedia, "path" | "mime">>;

export function AttachmentPreviewButton({ id, project, item }: {
  id: string;
  project: string | null;
  item: AgentContext | PreviewMedia;
}) {
  const [open, setOpen] = useState(false);
  const original = item.path ?? "";
  const text = "pasted" in item && item.pasted ? item.text : null;
  const media = "kind" in item ? item : mediaInfo(original);
  const previewUrl = "previewUrl" in item ? item.previewUrl : null;
  const basename = fileName(original);
  const name = "name" in item ? item.name : basename;
  const absolute = isAbsolutePath(original);
  const root = absolute ? original.slice(0, -basename.length) : project;
  const path = absolute ? basename : original;
  if (text == null && !previewUrl && (!root || !path || (!media?.kind && !isPdfPath(path)))) return null;

  return (
    <>
      <button id={id} type="button" title={`Preview ${name}`} aria-label={`Preview ${name}`}
        aria-haspopup="dialog" className={action} onClick={() => setOpen(true)}>
        <Eye id={id + "-icon"} size={12} />
      </button>
      {open && createPortal(
        <PreviewDialog id={id + "-dialog"} name={name} onClose={() => setOpen(false)}>
          {text != null ? <PastePreview id={id} text={text} /> : media ? (
            <MediaPreview id={id} name={name} project={root} path={path} kind={media.kind} mime={media.mime} previewUrl={previewUrl} />
          ) : root && (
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

/** Keep even a very long single line out of the WebView's layout and syntax highlighter. */
function PastePreview({ id, text }: { id: string; text: string }) {
  const [page, setPage] = useState(0);
  const size = 16_384;
  const pages = Math.ceil(text.length / size);
  function boundary(index: number) {
    const offset = index * size;
    // Keep a surrogate pair or CRLF on the same page.
    return offset && (/[\uDC00-\uDFFF]/.test(text[offset]) || (text[offset] === "\n" && text[offset - 1] === "\r")) ? offset - 1 : offset;
  }
  return <>
    <pre id={id + "-text"} key={page} tabIndex={0} className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs whitespace-pre-wrap wrap-anywhere select-text">
      {text.slice(boundary(page), boundary(page + 1))}
    </pre>
    {pages > 1 && <div id={id + "-pages"} className="flex items-center justify-center gap-3 border-t border-zinc-800 p-2 text-xs">
      <button id={id + "-previous"} type="button" disabled={!page} className={action} onClick={() => setPage(page - 1)}>Previous</button>
      <span id={id + "-page"} role="status">{page + 1} of {pages}</span>
      <button id={id + "-next"} type="button" disabled={page + 1 >= pages} className={action} onClick={() => setPage(page + 1)}>Next</button>
    </div>}
  </>;
}

function MediaPreview({ id, name, project, path, kind, mime, previewUrl }: {
  id: string;
  name: string;
  project: string | null;
  path: string;
  kind: AgentMedia["kind"];
  mime?: string;
  previewUrl: string | null;
}) {
  const [source, setSource] = useState(previewUrl);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (previewUrl || !project || !path || !mime) return;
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
        <img id={id + "-image"} src={source} alt={name} onError={failed} className="max-h-full max-w-full object-contain" />
      )}
    </div>
  );
}
