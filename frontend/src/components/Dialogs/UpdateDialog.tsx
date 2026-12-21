import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openGithubUrl } from "../../lib/git-client";
import { Button } from "../Button";
import { Dialog } from "./Dialog";
import type { UpdateDialogMode } from "../../lib/use-app-update";

type UpdateDialogProps = {
  open: boolean;
  mode: UpdateDialogMode;
  version: string;
  notes: string;
  progress: number | null;
  error: string | null;
  onClose: () => void;
  onInstall: () => void;
};

export function UpdateDialog({ open, mode, version, notes, progress, error, onClose, onInstall }: UpdateDialogProps) {
  const downloading = mode === "downloading";
  const title = dialogTitle(mode);
  const confirm = mode === "update" ? onInstall : undefined;

  return (
    <Dialog id="update-dialog" title={title} open={open} onClose={onClose} onEnter={confirm} panelClassName="max-w-lg">
      {mode === "update" || mode === "downloading" || mode === "notes" ? (
        <>
          <p id="update-dialog-version" className="text-sm text-zinc-400">
            {mode === "notes" ? `ce-ade ${version}` : `Version ${version} is ready to install.`}
          </p>
          <div
            id="update-dialog-notes"
            className="mt-3 max-h-64 overflow-auto text-sm leading-relaxed text-zinc-200 [overflow-wrap:anywhere]
              [&_h1]:text-lg [&_h2]:text-base [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold
              [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&>*+*]:mt-2
              [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_code]:rounded [&_code]:bg-zinc-800
              [&_code]:px-1 [&_pre]:overflow-x-auto [&_td]:p-1 [&_th]:p-1"
          >
            <Markdown
              remarkPlugins={[remarkGfm]}
              components={{
                img: ({ alt }) => alt,
                a: ({ href, children }) =>
                  href?.startsWith("https://github.com/") ? (
                    <a
                      href={href}
                      className="text-sky-400 underline underline-offset-2"
                      onClick={(event) => {
                        event.preventDefault();
                        void openGithubUrl(href).catch(console.error);
                      }}
                    >
                      {children}
                    </a>
                  ) : children,
              }}
            >
              {notes || "No release notes were published."}
            </Markdown>
          </div>
        </>
      ) : null}

      {mode === "current" ? (
        <p id="update-dialog-current" className="text-sm text-zinc-300">
          ce-ade {version} is the latest version.
        </p>
      ) : null}

      {mode === "error" && error ? (
        <p id="update-dialog-error" className="text-sm text-red-300">
          {error}
        </p>
      ) : null}

      {downloading ? (
        <div id="update-dialog-progress" className="mt-4">
          <div id="update-dialog-progress-track" className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
            <div
              id="update-dialog-progress-bar"
              className={progress === null ? "h-full w-1/3 animate-pulse bg-sky-500" : "h-full bg-sky-500 transition-[width]"}
              style={progress === null ? undefined : { width: `${progress}%` }}
            />
          </div>
          <p id="update-dialog-progress-label" className="mt-2 text-xs text-zinc-400">
            {progress === null ? "Downloading…" : `Downloading… ${progress}%`}
          </p>
        </div>
      ) : null}

      {downloading ? null : (
        <div id="update-dialog-actions" className="mt-4 flex justify-end gap-2">
          {mode === "update" ? (
            <Button id="update-dialog-later" variant="ghost" onClick={onClose}>
              <span id="update-dialog-later-label">Later</span>
            </Button>
          ) : (
            <Button id="update-dialog-close" variant="ghost" onClick={onClose}>
              <span id="update-dialog-close-label">Close</span>
            </Button>
          )}
          {mode === "update" ? (
            <Button id="update-dialog-install" variant="primary" autoFocus onClick={onInstall}>
              <span id="update-dialog-install-label">Update</span>
            </Button>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

function dialogTitle(mode: UpdateDialogMode) {
  if (mode === "notes") {
    return "What's new";
  }
  if (mode === "downloading") {
    return "Updating";
  }
  if (mode === "current") {
    return "Up to date";
  }
  if (mode === "error") {
    return "Update";
  }
  return "Update available";
}
