"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type ConfirmOptions = {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
};

const ConfirmContext = createContext<((options: ConfirmOptions) => Promise<boolean>) | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<((value: boolean) => void) | null>(null);
  const backdropPress = useRef(false);
  const [options, setOptions] = useState<ConfirmOptions | null>(null);

  const settle = useCallback((value: boolean) => {
    const resolve = pending.current;
    pending.current = null;
    backdropPress.current = false;
    if (dialog.current?.open) dialog.current.close();
    setOptions(null);
    resolve?.(value);
  }, []);

  const confirm = useCallback((next: ConfirmOptions) => {
    pending.current?.(false);
    backdropPress.current = false;
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
      setOptions(next);
    });
  }, []);

  useEffect(() => {
    if (!options || !dialog.current) return;
    if (!dialog.current.open) dialog.current.showModal();
    const focusId = options.danger ? "confirm-dialog-cancel" : "confirm-dialog-confirm";
    document.getElementById(focusId)?.focus({ preventScroll: true });
  }, [options]);

  const danger = !!options?.danger;
  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <dialog
        id="confirm-dialog"
        ref={dialog}
        className="confirmDialog"
        aria-labelledby="confirm-dialog-title"
        aria-describedby={options?.description ? "confirm-dialog-description" : undefined}
        onCancel={(event) => {
          event.preventDefault();
          settle(false);
        }}
        onClose={() => {
          if (pending.current) settle(false);
        }}
        onPointerDown={(event) => {
          backdropPress.current = event.target === event.currentTarget;
        }}
        onClick={(event) => {
          if (backdropPress.current && event.target === event.currentTarget) settle(false);
          backdropPress.current = false;
        }}
      >
        {options && (
          <div id="confirm-dialog-body">
            <h2 id="confirm-dialog-title">{options.title}</h2>
            {options.description && <p id="confirm-dialog-description">{options.description}</p>}
            <div id="confirm-dialog-actions" className="confirmActions">
              <button
                id="confirm-dialog-cancel"
                type="button"
                onClick={() => settle(false)}
              >
                {options.cancelLabel ?? "Cancel"}
              </button>
              <button
                id="confirm-dialog-confirm"
                type="button"
                className={danger ? "danger" : "primary"}
                onClick={() => settle(true)}
              >
                {options.confirmLabel ?? "Confirm"}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error("ConfirmProvider is missing");
  return confirm;
}
