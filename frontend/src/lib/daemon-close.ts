export type DaemonCloseChoice = "keep" | "kill" | "cancel";

type Ask = { turns: number };

let pending: ((choice: DaemonCloseChoice) => void) | null = null;

/** Asks whether the daemon should keep running or stop. Resolves when the modal answers. */
export function askDaemonClose(turns: number): Promise<DaemonCloseChoice> {
  pending?.("cancel");
  return new Promise((resolve) => {
    pending = resolve;
    window.dispatchEvent(new CustomEvent<Ask>("daemon-close-ask", { detail: { turns } }));
  });
}

export function resolveDaemonClose(choice: DaemonCloseChoice) {
  const resolve = pending;
  pending = null;
  resolve?.(choice);
}
