import { useCallback, useRef, useState } from "react";
import type { WindowMode } from "../../../types/git";

export function initialMode(label: string) {
  if (label.startsWith("workspace-dashboard-")) return "dashboard";
  if (label.startsWith("workspace-chat-")) return "chat";
  if (label.startsWith("workspace-knowledge-")) return "knowledge";
  if (label.startsWith("workspace-dumb-")) return "dumb";
  return "agent";
}

// Mount each editor on first use and keep its drafts alive across mode switches.
export function useWorkspaceMode(initial: WindowMode) {
  const [mode, setMode] = useState(initial);
  const modeRef = useRef(mode);
  const [started, setStarted] = useState(() => new Set([initial]));
  const showWorkspace = useCallback((next: WindowMode) => {
    modeRef.current = next;
    setStarted(previous => previous.has(next) ? previous : new Set(previous).add(next));
    setMode(next);
  }, []);
  return { mode, modeRef, showWorkspace, started };
}

export function startupState<T>(secondary: boolean, saved: T) {
  return secondary ? null : saved;
}

// Ignore late transcript deliveries after a different conversation takes focus.
export function currentDelivery(expected: string, current: string, writer: boolean) {
  return expected === current && !writer;
}
