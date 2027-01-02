import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ConnectDevice } from "../../../../../types/git";
import { useConnect } from "@/lib/stores/connect";
import { RemoteWorkspace } from "./RemoteWorkspace";

const close = () => useConnect.setState({ remote: "" });

export function useAgentComputers() {
  const devices = useConnect(state => state.view?.devices);
  return useMemo(() => devices?.filter(device => device.role === "agent") ?? [], [devices]);
}

// The local editor stays mounted behind the selected computer. Its commands
// are suspended by Workbench while this editor is active.
export function RemoteWorkbench({ computer, visible = true, covered = false }: { computer: ConnectDevice; visible?: boolean; covered?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const editor = panel.current!;
    const before = document.activeElement;
    const shortcut = (event: KeyboardEvent) => {
      if (editor.getClientRects().length && !event.defaultPrevented && event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        close();
      }
    };
    document.addEventListener("keydown", shortcut);
    const resize = () => setWide(editor.clientWidth >= 820);
    const observer = new ResizeObserver(resize);
    observer.observe(editor);
    resize();
    return () => {
      observer.disconnect();
      document.removeEventListener("keydown", shortcut);
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  return <div id="projects-host-view" ref={panel} hidden={covered} role="region" aria-label="Remote workspace"
    className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-zinc-900 text-zinc-100"
    onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") event.preventDefault();
    }}>
    <RemoteWorkspace key={computer.id} visible={visible} covered={covered} computer={computer} wide={wide}/>
  </div>;
}
