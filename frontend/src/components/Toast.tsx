import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { Check, CircleAlert, CircleCheck, Copy, Info, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn";
import { projectKey } from "../lib/paths";
import { useActiveProject } from "../lib/stores/projects";
import { dismissToast, useToasts, type ToastRecord, type ToastTone } from "../lib/stores/toasts";

const DEFAULT_TOAST_DELAY_MS = 3000;

function toastDomId(id: string) {
  return id.replace(/[^a-zA-Z0-9_-]/g, "-");
}

function toneIcon(tone: ToastTone) {
  if (tone === "error") return CircleAlert;
  if (tone === "warning") return TriangleAlert;
  if (tone === "success") return CircleCheck;
  return Info;
}

async function copyToastText(text: string) {
  try {
    await writeText(text);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}

type ToastProps = {
  toast: ToastRecord;
  /** Overrides the toast duration in milliseconds. Use null for manual dismissal. */
  delayMs?: number | null;
};

export function Toast({ toast, delayMs = toast.duration }: ToastProps) {
  const duration = delayMs === undefined ? DEFAULT_TOAST_DELAY_MS : delayMs;
  const key = toastDomId(toast.id);
  const Icon = toneIcon(toast.tone);
  const [copied, setCopied] = useState(false);
  const [paused, setPaused] = useState(false);
  const remaining = useRef(duration ?? 0);
  const startedAt = useRef(0);
  const copiedTimer = useRef<number | null>(null);

  useEffect(() => {
    remaining.current = duration ?? 0;
    setCopied(false);
  }, [duration, toast.id, toast.updatedAt]);

  useEffect(() => {
    if (duration === null || paused) return;
    startedAt.current = Date.now();
    const timer = window.setTimeout(() => dismissToast(toast.id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current));
    };
  }, [paused, duration, toast.id, toast.updatedAt]);

  useEffect(() => {
    return () => {
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    };
  }, []);

  const onCopy = () => {
    void copyToastText(toast.copyText)
      .then(() => {
        setCopied(true);
        if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
        copiedTimer.current = window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => setCopied(false));
  };

  return (
    <div
      id={`toast-${key}`}
      role={toast.tone === "error" || toast.tone === "warning" ? "alert" : "status"}
      aria-live={toast.tone === "error" || toast.tone === "warning" ? "assertive" : "polite"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false);
      }}
      className={cn(
        "pointer-events-auto w-80 max-w-[calc(100vw-2rem)] rounded-md border bg-zinc-900 px-3 py-2.5 shadow-2xl",
        toast.tone === "error" && "border-red-500/40 text-red-200",
        toast.tone === "warning" && "border-amber-900 text-amber-200",
        toast.tone === "success" && "border-emerald-900 text-emerald-200",
        toast.tone === "info" && "border-zinc-700 text-zinc-100",
      )}
    >
      <div id={`toast-${key}-header`} className="flex items-start gap-2">
        <Icon id={`toast-${key}-icon`} className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <div id={`toast-${key}-body`} className="min-w-0 flex-1">
          {toast.title ? (
            <p id={`toast-${key}-title`} className="pr-1 text-xs font-medium text-zinc-100">
              {toast.title}
            </p>
          ) : null}
          <p
            id={`toast-${key}-message`}
            className={cn("max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs leading-5 select-text", toast.title && "mt-0.5")}
          >
            {toast.message}
          </p>
          {toast.action && (
            <div className="mt-2 flex gap-2 text-xs">
              <button type="button" id={`toast-${key}-confirm`} className="rounded bg-amber-200 px-2 py-1 text-zinc-950 hover:bg-amber-100"
                onClick={() => { dismissToast(toast.id); toast.action?.onClick(); }}>
                {toast.action.label}
              </button>
              <button type="button" id={`toast-${key}-cancel`} className="rounded px-2 py-1 hover:bg-zinc-800"
                onClick={() => useToasts.getState().dismiss(toast.id, true)}>
                Cancel
              </button>
            </div>
          )}
        </div>
        <div id={`toast-${key}-actions`} className="flex shrink-0 items-center gap-0.5">
          <button
            id={`toast-${key}-copy`}
            type="button"
            aria-label={copied ? "Copied" : "Copy notification"}
            title={copied ? "Copied" : "Copy notification"}
            onClick={onCopy}
            className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            {copied ? <Check id={`toast-${key}-copy-icon`} className="size-3.5" aria-hidden="true" /> : <Copy id={`toast-${key}-copy-icon`} className="size-3.5" aria-hidden="true" />}
          </button>
          <button
            id={`toast-${key}-close`}
            type="button"
            aria-label="Close notification"
            title="Close notification"
            onClick={() => useToasts.getState().dismiss(toast.id, true)}
            className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X id={`toast-${key}-close-icon`} className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

/** Stack of in-app toast notifications, anchored above the status bar. */
export function ToastHost() {
  const project = useActiveProject();
  const owner = project ? projectKey(project.path) : null;
  const toasts = useToasts((state) => state.toasts).filter(
    (toast) => toast.projectKey === undefined || toast.projectKey === owner,
  );
  if (toasts.length === 0) return null;

  return (
    <div id="toast-host" className="pointer-events-none fixed right-3 bottom-10 z-[60] flex flex-col-reverse gap-2">
      {toasts.map((toast) => (
        <Toast key={toast.id} toast={toast} />
      ))}
    </div>
  );
}
