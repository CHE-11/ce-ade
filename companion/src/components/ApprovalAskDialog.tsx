"use client";

import { useEffect, useRef, useState } from "react";
import { ChatMarkdown } from "./ChatMarkdown";
import type { ApprovalAsk } from "../lib/catalog";

export function ApprovalAskDialog({
  open,
  command,
  options,
  review,
  busy,
  onAsk,
  onClose,
}: {
  open: boolean;
  command: string;
  options?: ApprovalAsk;
  review?: string;
  busy: boolean;
  onAsk: (model: string, thinking: string) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [model, setModel] = useState(options?.model ?? "");
  const [thinking, setThinking] = useState(options?.thinking ?? "");
  useEffect(() => {
    if (!open) return;
    setModel(options?.model ?? "");
    setThinking(options?.thinking ?? "");
  }, [open, options?.model, options?.thinking]);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);
  const error = review?.startsWith("error:") ? review.slice(6) : "";
  const reply = review && !error ? review : "";
  return (
    <dialog
      id="approval-ask-dialog"
      ref={dialog}
      className="confirmDialog approvalAskDialog"
      aria-labelledby="approval-ask-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      {open && (
        <div id="approval-ask-body">
          <h2 id="approval-ask-title">Ask AI if this is safe</h2>
          <p id="approval-ask-hint">
            Sends the full command, request, and any local scripts it calls to the selected model. The command is not run.
          </p>
          <pre id="approval-ask-command">{command || "The agent did not provide command details."}</pre>
          <div id="approval-ask-fields" className="approvalAskFields">
            <label id="approval-ask-model-label" htmlFor="approval-ask-model">
              Model
              <select
                id="approval-ask-model"
                value={model}
                disabled={busy}
                onChange={(event) => setModel(event.target.value)}
              >
                <option value="">Choose a model</option>
                {(options?.models ?? []).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
                {model && !(options?.models ?? []).some((item) => item.id === model) ? (
                  <option value={model}>{model}</option>
                ) : null}
              </select>
            </label>
            <label id="approval-ask-thinking-label" htmlFor="approval-ask-thinking">
              Thinking
              <select
                id="approval-ask-thinking"
                value={thinking}
                disabled={busy}
                onChange={(event) => setThinking(event.target.value)}
              >
                <option value="">Model default</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </label>
          </div>
          {options?.error && !options.ready ? <p id="approval-ask-setup" role="status">{options.error}</p> : null}
          {busy ? <p id="approval-ask-status" role="status">Asking the model if this is safe to run…</p> : null}
          {error ? <p id="approval-ask-error" role="alert">{error}</p> : null}
          {reply ? (
            <div id="approval-ask-reply">
              <ChatMarkdown>{reply}</ChatMarkdown>
            </div>
          ) : null}
          <div id="approval-ask-actions" className="confirmActions">
            <button id="approval-ask-close" type="button" onClick={onClose}>
              Close
            </button>
            <button
              id="approval-ask-send"
              type="button"
              className="primary"
              disabled={busy || !model.trim()}
              onClick={() => onAsk(model.trim(), thinking)}
            >
              {busy ? "Asking…" : reply ? "Ask again" : "Ask AI"}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
