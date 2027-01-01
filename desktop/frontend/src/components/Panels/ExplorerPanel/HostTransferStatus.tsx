import { CircleCheck, CircleSlash, CircleX, Download, ExternalLink, Upload, X } from "lucide-react";
import { useEffect } from "react";
import { dismissTransfer, useTransfers } from "@/lib/connect/transfers";
import { Button } from "../../Button";

/** Progress of a transfer with a paired computer. It keeps running while the Explorer is hidden. */
export function HostTransferStatus({ id, host, computer, reveal }: { id: string; host: string; computer: string; reveal: (folder: string) => void }) {
  const transfer = useTransfers(state => state[host]);
  const state = transfer?.state;
  const quiet = (state === "done" && transfer.kind === "upload" && !transfer.message) || state === "cancelled";
  useEffect(() => {
    if (!quiet) return;
    const timer = window.setTimeout(() => dismissTransfer(host), 5000);
    return () => window.clearTimeout(timer);
  }, [quiet, host]);
  if (!transfer) return null;
  const { kind, files, finished, progress, message, folder } = transfer;
  const count = files === 1 ? "1 file" : files + " files";
  const running = state === "running";
  const Icon = running ? kind === "upload" ? Upload : Download : state === "done" ? CircleCheck : state === "failed" ? CircleX : CircleSlash;
  const label = running
    ? !files ? "Preparing…" : (kind === "upload" ? "Uploading " : "Downloading ") + (files === 1 ? count : Math.min(finished + 1, files) + " of " + count)
    : state === "done" ? (kind === "upload" ? "Uploaded " : "Downloaded ") + count
    : state === "failed" ? (kind === "upload" ? "Upload failed" : "Download failed") : "Transfer cancelled";
  const percent = Math.round(Math.min(1, progress) * 100);
  return (
    <div id={id} className="shrink-0 border-b border-zinc-800 px-3 py-1.5 text-xs">
      <div id={id + "-row"} className="flex min-h-6 min-w-0 items-center gap-2">
        <Icon id={id + "-icon"} size={13} aria-hidden="true"
          className={state === "done" ? "shrink-0 text-emerald-400" : state === "failed" ? "shrink-0 text-red-400" : "shrink-0 text-zinc-400"} />
        <span id={id + "-label"} role={state === "failed" ? "alert" : "status"} title={computer} className="min-w-0 flex-1 truncate text-zinc-300">{label}</span>
        {running ? <>
          <span id={id + "-percent"} className="shrink-0 tabular-nums text-zinc-500">{percent}%</span>
          <Button id={id + "-cancel"} size="xs" variant="ghost" onClick={transfer.cancel}>Cancel</Button>
        </> : <>
          {state === "done" && folder && <Button id={id + "-show"} size="xs" variant="ghost" onClick={() => reveal(folder)}>
            <ExternalLink id={id + "-show-icon"} size={12} />Show
          </Button>}
          <button id={id + "-dismiss"} type="button" aria-label="Dismiss" title="Dismiss" onClick={() => dismissTransfer(host)}
            className="flex size-5 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 focus-visible:ring-1 focus-visible:ring-sky-400">
            <X id={id + "-dismiss-icon"} size={12} />
          </button>
        </>}
      </div>
      {running && <div id={id + "-bar"} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
        className="mt-1 h-1 overflow-hidden rounded-full bg-zinc-800">
        <div id={id + "-bar-fill"} className="h-full rounded-full bg-sky-400 motion-safe:transition-[width]" style={{ width: percent + "%" }} />
      </div>}
      {message && <p id={id + "-message"} className="mt-0.5 wrap-break-word text-zinc-400">{message}</p>}
    </div>
  );
}
