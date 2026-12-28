import { useLayoutEffect, useRef, useState } from "react";
import type { AgentServiceStatus } from "../../../../types/agents";
import { updateAgentService } from "../../lib/agent-client";
import { messageOf } from "../../lib/tree";
import { Button } from "../Button";
import { Dialog } from "./Dialog";

export function DaemonUpdateDialog({ service, target, onClose }: {
  service: AgentServiceStatus;
  target?: string;
  onClose: (updated?: AgentServiceStatus) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const updating = useRef(false);
  const { turns, epoch } = service;

  useLayoutEffect(() => {
    const previous = document.activeElement;
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  useLayoutEffect(() => {
    document.getElementById(busy ? "daemon-update-actions" : "daemon-update-later")?.focus();
  }, [busy]);

  function dismiss() {
    if (!updating.current) onClose();
  }

  async function update() {
    if (!epoch || updating.current) return;
    updating.current = true;
    setBusy(true);
    setError("");
    try {
      onClose(await updateAgentService(epoch));
    } catch (caught) {
      updating.current = false;
      setBusy(false);
      setError(messageOf(caught));
    }
  }

  return (
    <Dialog id="daemon-update-dialog" title="Update the agent daemon?" open onClose={dismiss} panelClassName="max-w-md">
      <p id="daemon-update-copy" className="text-sm wrap-break-word text-zinc-300">
        {target && service.version
          ? `ce-ade is now v${target}. The daemon is still on v${service.version}.`
          : "The running daemon is from another build of ce-ade."}{" "}
        Updating stops the daemon and all running agents. Only the daemon restarts.
      </p>
      {turns > 0 && (
        <p id="daemon-update-turns" className="mt-2 text-sm font-medium text-amber-300">
          {turns === 1 ? "1 active turn will be interrupted." : `${turns} active turns will be interrupted.`}
        </p>
      )}
      {error && <p id="daemon-update-error" role="alert" className="mt-2 text-sm wrap-break-word text-red-300">{error}</p>}
      <div
        id="daemon-update-actions"
        tabIndex={-1}
        className="mt-4 flex flex-wrap justify-end gap-2"
        onKeyDown={event => {
          if (event.key !== "Tab") return;
          event.preventDefault();
          if (!busy) {
            const later = document.getElementById("daemon-update-later");
            const confirm = document.getElementById("daemon-update-confirm");
            (document.activeElement === later ? confirm : later)?.focus();
          }
        }}
      >
        <Button id="daemon-update-later" disabled={busy} onClick={dismiss}>
          {error ? "Close" : "Not now"}
        </Button>
        <Button id="daemon-update-confirm" variant="destructive" aria-live="polite" disabled={busy || !epoch} onClick={() => void update()}>
          {busy ? "Updating…" : error ? "Try again" : "Stop and update"}
        </Button>
      </div>
    </Dialog>
  );
}
