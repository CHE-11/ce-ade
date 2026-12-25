import { useEffect, useRef, useState } from "react";
import { ListOrdered, X } from "lucide-react";
import type { QueuedMessage } from "../lib/catalog";

export function visibleQueue(queue?: QueuedMessage[]) {
  return Array.isArray(queue)
    ? queue.filter((item) => item && typeof item.text === "string" && item.text.trim())
    : [];
}

export function QueueDrawer({
  queue,
  act,
  busy = false,
}: {
  queue: QueuedMessage[];
  act?: (item: string, action: "cancel" | "send") => void;
  busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const count = queue.length;
  useEffect(() => {
    if (!count && dialog.current?.open) dialog.current.close();
  }, [count]);
  if (!count) return null;
  const label = count === 1 ? "1 queued message" : count + " queued messages";
  return (
    <>
      <button
        id="queued-messages-toggle"
        type="button"
        className="queuedToggle"
        aria-label={label}
        title="Queued messages"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="queued-messages-drawer"
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        <ListOrdered id="queued-messages-icon" size={16} />
        <b id="queued-messages-count" className="queuedCount" aria-hidden="true">
          {count}
        </b>
      </button>
      <dialog
        id="queued-messages-drawer"
        ref={dialog}
        className="queueDrawer"
        aria-labelledby="queued-messages-title"
        onClose={() => {
          setOpen(false);
          document.getElementById("queued-messages-toggle")?.focus({ preventScroll: true });
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
      >
        <div id="queued-messages-panel">
          <header id="queued-messages-header">
            <h2 id="queued-messages-title">Queued messages</h2>
            <button
              id="queued-messages-close"
              type="button"
              aria-label="Close queued messages"
              onClick={() => dialog.current?.close()}
            >
              <X id="queued-messages-close-icon" size={16} />
            </button>
          </header>
          <ol id="queued-messages-list">
            {queue.map((item, index) => {
              const id = item.id || String(index);
              return (
                <li id={"queued-message-" + id} key={id}>
                  <small id={"queued-message-label-" + id}>Queued</small>
                  <p id={"queued-message-text-" + id}>{item.text}</p>
                  {act && item.id && (
                    <div id={"queued-message-actions-" + id} className="queuedActions">
                      <button
                        id={"queued-message-cancel-" + id}
                        type="button"
                        disabled={busy}
                        aria-label={"Cancel queued message: " + item.text}
                        onClick={() => act(item.id, "cancel")}
                      >
                        Cancel
                      </button>
                      <button
                        id={"queued-message-send-" + id}
                        type="button"
                        className="queuedSend"
                        disabled={busy}
                        aria-label={"Send now: " + item.text}
                        onClick={() => act(item.id, "send")}
                      >
                        Send now
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      </dialog>
    </>
  );
}
