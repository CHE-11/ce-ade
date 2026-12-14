import { create } from "zustand";

export type ToastTone = "info" | "success" | "warning" | "error";

export type ToastInput = {
  /** Normalized project key for notifications that only apply in one project. */
  projectKey?: string;
  action?: { label: string; onClick: () => void };
  id?: string;
  title?: string;
  message: string;
  tone?: ToastTone;
  /** Milliseconds before the toast closes itself. `null` keeps it until the user closes it. */
  duration?: number | null;
  /** Text placed on the clipboard. Defaults to the title and message. */
  copyText?: string;
  onClose?: () => void;
};

export type ToastRecord = {
  projectKey?: string;
  action?: ToastInput["action"];
  id: string;
  title: string | null;
  message: string;
  tone: ToastTone;
  duration: number | null;
  copyText: string;
  updatedAt: number;
  onClose?: () => void;
};

type ToastStore = {
  toasts: ToastRecord[];
  show: (input: ToastInput) => string;
  dismiss: (id: string, fromUser?: boolean) => void;
  clear: () => void;
};

const MAX_TOASTS = 6;
let toastSeq = 0;

function defaultDuration(tone: ToastTone): number | null {
  if (tone === "error") return null;
  if (tone === "warning") return 8000;
  return 5000;
}

function copyPayload(title: string | null, message: string, copyText?: string) {
  if (copyText !== undefined) return copyText;
  return title ? `${title}\n${message}` : message;
}

function nextId() {
  toastSeq += 1;
  return `toast-${toastSeq}`;
}

export const useToasts = create<ToastStore>((set, get) => ({
  toasts: [],
  show: (input) => {
    const message = input.message.trim();
    if (!message) return input.id ?? "";
    const tone = input.tone ?? "info";
    const id = input.id?.trim() || nextId();
    const title = input.title?.trim() || null;
    const record: ToastRecord = {
      projectKey: input.projectKey,
      id,
      title,
      message,
      tone,
      duration: input.duration === undefined ? defaultDuration(tone) : input.duration,
      copyText: copyPayload(title, message, input.copyText),
      updatedAt: Date.now(),
      onClose: input.onClose,
      action: input.action,
    };
    set((state) => {
      const existing = state.toasts.findIndex((toast) => toast.id === id);
      if (existing >= 0) {
        const next = state.toasts.slice();
        next[existing] = record;
        return { toasts: next };
      }
      const next = [...state.toasts, record];
      return { toasts: next.length > MAX_TOASTS ? next.slice(next.length - MAX_TOASTS) : next };
    });
    return id;
  },
  dismiss: (id, fromUser = false) => {
    const current = get().toasts.find((toast) => toast.id === id);
    if (!current) return;
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
    if (fromUser) current.onClose?.();
  },
  clear: () => set({ toasts: [] }),
}));

/** Show a toast notification. Returns the toast id. */
export function showToast(input: string | ToastInput) {
  return useToasts.getState().show(typeof input === "string" ? { message: input } : input);
}

export function dismissToast(id: string) {
  useToasts.getState().dismiss(id);
}

export function toastInfo(message: string, title?: string) {
  return showToast({ message, title, tone: "info" });
}

export function toastSuccess(message: string, title?: string) {
  return showToast({ message, title, tone: "success" });
}

export function toastWarning(message: string, title?: string) {
  return showToast({ message, title, tone: "warning" });
}

export function toastError(message: string, title?: string) {
  return showToast({ message, title, tone: "error" });
}
