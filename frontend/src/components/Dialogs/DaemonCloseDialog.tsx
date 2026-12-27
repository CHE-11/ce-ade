import { useEffect, useState } from "react";
import { resolveDaemonClose } from "../../lib/daemon-close";
import { Button } from "../Button";
import { Dialog } from "./Dialog";

function turnCopy(turns: number) {
  return turns === 1
    ? "1 agent is still running in the daemon."
    : `${turns} agents are still running in the daemon.`;
}

export function DaemonCloseDialog({
  turns,
  open,
  onKeep,
  onKill,
  onCancel,
}: {
  turns: number;
  open: boolean;
  onKeep: () => void;
  onKill: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog id="daemon-close-dialog" title="Agents still running" open={open} onClose={onCancel} onEnter={onKeep} panelClassName="max-w-md">
      <p id="daemon-close-dialog-copy" className="text-sm wrap-break-word text-zinc-300">
        {turnCopy(turns)} Keep the daemon running, or kill it and stop every agent?
      </p>
      <div id="daemon-close-dialog-actions" className="mt-4 flex justify-end gap-2">
        <Button id="daemon-close-dialog-cancel" variant="ghost" aria-keyshortcuts="Escape" onClick={onCancel}>
          <span id="daemon-close-dialog-cancel-label">Cancel</span>
          <kbd id="daemon-close-dialog-cancel-shortcut" className="rounded border border-zinc-600 px-1 font-mono text-[10px]">Esc</kbd>
        </Button>
        <Button id="daemon-close-dialog-kill" variant="destructive" onClick={onKill}>
          <span id="daemon-close-dialog-kill-label">Kill daemon</span>
        </Button>
        <Button id="daemon-close-dialog-keep" variant="primary" autoFocus aria-keyshortcuts="Enter" onClick={onKeep}>
          <span id="daemon-close-dialog-keep-label">Keep running</span>
          <kbd id="daemon-close-dialog-keep-shortcut" className="rounded border border-white/40 bg-black/20 px-1 font-mono text-[10px]">
            Enter
          </kbd>
        </Button>
      </div>
    </Dialog>
  );
}

/** Listens for a window close that still has daemon turns and asks what to do. */
export function DaemonCloseHost() {
  const [turns, setTurns] = useState<number | null>(null);

  useEffect(() => {
    const onAsk = (event: Event) => {
      setTurns((event as CustomEvent<{ turns: number }>).detail.turns);
    };
    window.addEventListener("daemon-close-ask", onAsk);
    return () => window.removeEventListener("daemon-close-ask", onAsk);
  }, []);

  function answer(choice: "keep" | "kill" | "cancel") {
    setTurns(null);
    resolveDaemonClose(choice);
  }

  return (
    <DaemonCloseDialog
      turns={turns ?? 0}
      open={turns !== null}
      onKeep={() => answer("keep")}
      onKill={() => answer("kill")}
      onCancel={() => answer("cancel")}
    />
  );
}
