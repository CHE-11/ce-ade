import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Monitor } from "lucide-react";
import { HostOptions, useWorkspaceHosts, type HostSelection } from "../../../../../companion/src/components/WorkspaceHosts";
import { Button } from "../../Button";
import { DaemonPanel } from "./DaemonPanel";

// Connect stays mounted even when its pane is hidden. Open a connection only
// inside the active dialog, using the latest saved grants and host selection.
function SelectedHost({ id, name, close }: { id: string; name?: string; close: () => void }) {
  const selection = useWorkspaceHosts(false);
  return <RemoteWorkbench selection={selection} close={close} name={name} returnFocus={id}/>;
}

export function RemoteWorkspaceButton({ id, name, className }: { id: string; name?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button id={id} className={className} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Monitor id={id + "-icon"} size={16}/> Connect to computer
    </Button>
    {open && createPortal(<SelectedHost id={id} name={name} close={() => setOpen(false)}/>, document.body)}
  </>;
}

// Keep local panels mounted but inert. The local command dispatcher also
// skips modal workspaces, so Ctrl+S and Ctrl+P can never target a local file.
export function RemoteWorkbench({ selection, close, name = "My desktop", returnFocus = "projects-host" }: {
  selection: HostSelection; close: () => void; name?: string; returnFocus?: string;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const dialog = panel.current!;
    dialog.showModal();
    const resize = () => setWide(dialog.clientWidth >= 820);
    const observer = new ResizeObserver(resize);
    observer.observe(dialog);
    resize();
    return () => {
      observer.disconnect();
      dialog.close();
      document.getElementById(returnFocus)?.focus();
    };
  }, [returnFocus]);

  return <dialog id="projects-host-view" ref={panel} aria-modal="true" aria-label="Remote workspace"
    className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none overflow-auto bg-zinc-950 text-xs text-zinc-100 [overflow-wrap:anywhere]"
    onCancel={event => event.preventDefault()}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.defaultPrevented || event.nativeEvent.isComposing) return;
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        close();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
      }
    }}>
    <header id="remote-workbench-toolbar" className="sticky top-0 z-10 flex min-w-0 items-center gap-2 border-b border-zinc-800 bg-zinc-950 px-3 py-2">
      <select id="remote-host-picker" aria-label="Workspace host" className="h-7 min-w-0 max-w-72 flex-1 rounded border border-zinc-700 bg-zinc-900 px-2"
        value={selection.saved?.computer.owner ?? "add"} onFocus={selection.refresh}
        onChange={e => e.target.value === "local" ? close() : selection.select(e.target.value)}>
        <option id="remote-host-local" value="local">This computer</option>
        <HostOptions selection={selection} prefix="remote-host-"/>
      </select>
      <div id="remote-drag-area" data-tauri-drag-region="" className="h-7 flex-1"/>
      <Button id="remote-return" size="sm" variant="ghost" title="Return to this computer (Alt+Left)" onClick={close}>This computer</Button>
    </header>
    <div id="remote-workbench-content" className="min-w-0 px-3">
      <DaemonPanel name={name} selection={selection} wide={wide}/>
    </div>
  </dialog>;
}
