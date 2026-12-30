import { create } from "zustand";

type RelayStatus = {
  phase: "setup" | "stopped" | "connecting" | "reconnecting" | "connected" | "controller" | "failed";
  detail: string;
};

// ConnectRuntime owns the transport. The status bar only needs its current summary.
export const useRelayStatus = create<RelayStatus | null>(() => null);
