import { Check, CheckCheck, Loader2, Square, X } from "lucide-react";
import { useState } from "react";
import { useAgents } from "../../lib/stores/agents";
import { toastError } from "../../lib/stores/toasts";
import { messageOf } from "../../lib/tree";
import { Button } from "../Button";
import type { DashboardCard } from "./dashboard-cards";
import { clearSelection, dismissFailure, useDashboardState } from "./dashboard-state";

type Props = {
  id: string;
  cards: readonly DashboardCard[];
};

export function DashboardBulkBar({ id, cards }: Props) {
  const selectedKeys = useDashboardState((state) => state.selectedKeys);
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);

  const selected = cards.filter((card) => selectedKeys[card.key]);
  if (!selected.length) return null;

  const unread = selected.filter((card) => !card.plan && card.kind === "attention");
  const failures = selected.filter((card) => card.kind === "failure" && card.cause !== null);
  const running = selected.filter((card) => card.kind === "running");

  const markRead = () => {
    const store = useAgents.getState();
    for (const card of unread) store.markSeen(card.projectPath, card.agent, card.session);
    clearSelection();
  };

  const dismissAll = () => {
    for (const card of failures) {
      if (card.cause !== null) dismissFailure(card.key, card.cause);
    }
    clearSelection();
  };

  const stopAll = async () => {
    if (!confirmStop) {
      setConfirmStop(true);
      return;
    }
    setStopping(true);
    try {
      const store = useAgents.getState();
      await Promise.allSettled(running.map((card) => store.stopChat(card.projectPath, card.agent, card.session)));
      clearSelection();
    } catch (caught) {
      toastError(messageOf(caught), "Could not stop selected chats");
    } finally {
      setStopping(false);
      setConfirmStop(false);
    }
  };

  return (
    <div
      id={id}
      role="region"
      aria-label="Bulk chat actions"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs text-zinc-100"
    >
      <span id={`${id}-count`} className="font-medium tabular-nums">
        {selected.length} {selected.length === 1 ? "chat" : "chats"} selected
      </span>
      <div id={`${id}-actions`} className="flex flex-wrap items-center gap-1.5">
        {unread.length ? (
          <Button id={`${id}-mark-read`} size="xs" variant="secondary" onClick={markRead}>
            <CheckCheck id={`${id}-mark-read-icon`} size={12} /> Mark read ({unread.length})
          </Button>
        ) : null}
        {failures.length ? (
          <Button id={`${id}-dismiss`} size="xs" variant="secondary" onClick={dismissAll}>
            <Check id={`${id}-dismiss-icon`} size={12} /> Dismiss failures ({failures.length})
          </Button>
        ) : null}
        {running.length ? (
          <Button
            id={`${id}-stop`}
            size="xs"
            variant={confirmStop ? "primary" : "secondary"}
            disabled={stopping}
            onClick={() => void stopAll()}
          >
            {stopping ? <Loader2 id={`${id}-stop-busy`} size={12} className="motion-safe:animate-spin" /> : <Square id={`${id}-stop-icon`} size={11} />}
            {confirmStop ? `Confirm stop (${running.length})` : `Stop (${running.length})`}
          </Button>
        ) : null}
      </div>
      <button
        id={`${id}-clear`}
        type="button"
        onClick={() => {
          setConfirmStop(false);
          clearSelection();
        }}
        className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-zinc-50 focus-visible:outline-1 focus-visible:outline-sky-500"
      >
        <X id={`${id}-clear-icon`} size={12} /> Clear
      </button>
    </div>
  );
}
