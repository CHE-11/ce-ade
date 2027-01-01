import { useEffect, useRef, useState } from "react";
import { ListOrdered, X } from "lucide-react";
import type { QueueAction, QueuedMessage } from "../lib/catalog";

export function visibleQueue(queue?: QueuedMessage[]) {
  return Array.isArray(queue)
    ? queue.filter((item) => item && typeof item.text === "string" && item.text.trim())
    : [];
}

export function QueueDrawer({
  queue,
  agent,
  providers,
  canSwitch,
  act,
  busy = false,
}: {
  queue: QueuedMessage[];
  agent: string;
  providers: { id: string; label: string }[];
  canSwitch: boolean;
  act?: (item: string, action: QueueAction) => void;
  busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const count = queue.length;
  useEffect(() => {
    if (!count && dialog.current?.open) dialog.current.close();
  }, [count]);
  if (!count) return null;
  const providerLabel = (name: string) => providers.find(p => p.id === name)?.label ?? name;
  let following = agent;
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
          {act && canSwitch && providers.length > 1 && queue.some(item => item.provider !== undefined) && (
            <p id="queued-provider-hint">Switching shares recent chat text and continues the chat on that provider.</p>
          )}
          <ol id="queued-messages-list">
            {queue.map((item, index) => {
              const id = item.id || String(index);
              const inherited = following;
              following = item.provider || following;
              return (
                <li id={"queued-message-" + id} key={id}>
                  {act && item.id && (
                    <div id={"queued-message-actions-" + id} className="queuedActions">
                      {item.provider !== undefined && (canSwitch && (providers.length > 1 || item.provider) ? (
                        <select
                          id={"queued-message-provider-" + id}
                          aria-label={"Provider for queued message: " + item.text}
                          disabled={busy}
                          value={item.provider ?? ""}
                          onChange={event => act(item.id, { action: "provider", provider: event.target.value || null })}
                        >
                          <option id={"queued-message-follow-" + id} value="">Follow chat · {providerLabel(inherited)}</option>
                          {item.provider && !providers.some(p => p.id === item.provider) && (
                            <option id={"queued-message-unavailable-" + id} value={item.provider} disabled>{item.provider} (unavailable)</option>
                          )}
                          {providers.map(({ id: name, label }, index) => (
                            <option id={"queued-message-option-" + id + "-" + index} key={name} value={name}>{label}</option>
                          ))}
                        </select>
                      ) : <span id={"queued-message-provider-" + id}>{providerLabel(following)}</span>)}
                      <button
                        id={"queued-message-cancel-" + id}
                        type="button"
                        disabled={busy}
                        aria-label={"Cancel queued message: " + item.text}
                        onClick={() => act(item.id, { action: "cancel" })}
                      >
                        Cancel
                      </button>
                      {/* A computer that names no provider here can only cancel. */}
                      {item.provider !== undefined && <button
                        id={"queued-message-send-" + id}
                        type="button"
                        className="queuedSend"
                        disabled={busy}
                        aria-label={"Send now: " + item.text}
                        onClick={() => act(item.id, { action: "send" })}
                      >
                        Send now
                      </button>}
                    </div>
                  )}
                  <p id={"queued-message-text-" + id}>{item.text}</p>
                </li>
              );
            })}
          </ol>
        </div>
      </dialog>
    </>
  );
}
