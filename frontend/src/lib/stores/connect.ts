import { create } from "zustand";
import type { ConnectRequest, ConnectView } from "../../../../types/git";
import { connect } from "../git-client";

type State = {
  /** Missing until the daemon answered, and while this computer uses no part of Connect. */
  view?: ConnectView;
  error: string;
  /** The paired computer that is open in the remote workspace. */
  remote: string;
};

export const useConnect = create<State>(() => ({ error: "", remote: "" }));

const text = (error: unknown) => error instanceof Error ? error.message : String(error);
let watching = 0;
let wake: (() => void) | undefined;

/** An open Connect panel wants the daemon. Without one, looking must not start it. */
export function watchConnect() {
  watching++;
  wake?.();
  return () => { watching--; };
}
export const connectShown = () => watching > 0;

/** Changes something and returns what went wrong, or nothing. */
export async function changeConnect(request: ConnectRequest) {
  try {
    const view = await connect(request);
    if (view) useConnect.setState({ view, error: "" });
    // Follow the daemon that this request may have started.
    wake?.();
    return "";
  } catch (error) { return text(error); }
}

/** Follows the daemon for as long as the main window lives. */
export function followConnect() {
  let stopped = false;
  async function follow() {
    let after: number | undefined;
    while (!stopped) {
      let idle = false;
      try {
        const view = await connect({ action: "state", after, passive: !watching });
        if (stopped) return;
        after = view?.revision;
        idle = !view;
        useConnect.setState({ view: view ?? undefined, error: "" });
      } catch (error) {
        if (stopped) return;
        after = undefined;
        idle = true;
        useConnect.setState({ error: text(error) });
      }
      if (idle) await new Promise<void>(resolve => {
        const timer = setTimeout(done, watching ? 3000 : 60_000);
        function done() { clearTimeout(timer); wake = undefined; resolve(); }
        wake = done;
      });
    }
  }
  void follow();
  return () => { stopped = true; wake?.(); };
}
