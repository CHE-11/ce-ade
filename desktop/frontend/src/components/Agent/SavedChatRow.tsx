import { CircleX, Cloud, Monitor, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes } from "react";
import { createPortal } from "react-dom";
import type { PortableTranscript } from "../../../../types/git";
import { agentTranscripts, transcriptSettings } from "@/lib/git-client";
import { continueTranscript, useAgents } from "@/lib/stores/agents";
import { useEditor } from "@/lib/stores/editor";
import { dismissToast, showToast, toastError } from "@/lib/stores/toasts";
import { absoluteTime, relativeTime } from "@/lib/time";
import { messageOf } from "@/lib/tree";
import { cn } from "@/lib/cn";
import { AgentMarkdown } from "./AgentMarkdown";
import { AgentBrandIcon, hasAgentBrand } from "./AgentBrandIcon";

type Selection = {
  project: string;
  item: PortableTranscript;
  enabled: boolean;
  details?: boolean;
  activate?: () => Promise<boolean>;
  onDelete?: () => void;
};

let latestOpen = 0;

async function fetchChat(project: string, item: PortableTranscript) {
  const { path } = await transcriptSettings();
  const chats = await agentTranscripts(project, [], undefined, undefined, path);
  const chat = chats.find(c => c.projectId === item.projectId && c.id === item.id && c.agent === item.agent);
  if (!chat?.messages.length) throw new Error("This conversation is no longer available.");
  return chat;
}

export function useSyncedChat(id: string) {
  const [selection, setSelection] = useState<Selection>();
  async function open(target: Selection) {
    const ticket = ++latestOpen;
    const { project, item, enabled, activate, details } = target;
    if (!enabled || details) return setSelection(target);
    const toast = showToast({ message: "Opening synced chat...", duration: null });
    try {
      if (activate && !await activate()) return;
      if (ticket !== latestOpen) return;
      const before = useAgents.getState().active;
      const chat = await fetchChat(project, item);
      if (ticket !== latestOpen || before !== useAgents.getState().active) return;
      const name = continueTranscript(project, chat);
      if (!name) throw new Error("Open this project to continue.");
      useEditor.getState().openAgent(chat.agent, name);
    } catch (error) {
      if (ticket === latestOpen) toastError(messageOf(error));
    } finally {
      dismissToast(toast);
    }
  }
  return {
    open,
    dialog: selection ? createPortal(
      <SavedChatDialog key={selection.item.id} id={id} {...selection} close={() => setSelection(undefined)} />, document.body,
    ) : null,
  };
}

export function SavedChatRow({ id, item, grouped, style, wrap, computerName, compactMetadata, onOpen, onMenu, onPointerDown, onKeyDown }: Pick<HTMLAttributes<HTMLButtonElement>, "onPointerDown" | "onKeyDown"> & {
  compactMetadata?: boolean;
  id: string;
  item: PortableTranscript;
  grouped: boolean;
  style?: CSSProperties;
  wrap?: boolean;
  computerName?: string;
  onOpen: (details: boolean) => void;
  onMenu?: (x: number, y: number) => void;
}) {
  const iconClass = computerName ? "mr-0.5 size-[0.8em]" : "size-[0.92em]";
  const brand = hasAgentBrand(item.agent)
    ? <AgentBrandIcon id={id + "-icon"} agent={item.agent} className={iconClass} />
    : <Sparkles id={id + "-icon"} className={cn("shrink-0 text-violet-300", iconClass)} />;
  const title = item.title.trim() || "Untitled chat";
  const hint = [title, "Synced", item.runningOn?.length && "Running on " + item.runningOn.join(", "), "Right-click for sharing details", item.sourceDevice, item.updatedAt && absoluteTime(item.updatedAt)].filter(Boolean).join(" · ");
  return (
    <button id={id} type="button" style={style} title={hint}
      aria-label={title + " - Open synced chat"} onClick={() => onOpen(false)}
      onPointerDown={onPointerDown} onKeyDown={onKeyDown}
      aria-keyshortcuts={onKeyDown ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
      onContextMenu={event => {
        event.preventDefault();
        event.stopPropagation();
        if (onMenu) onMenu(event.clientX, event.clientY);
        else onOpen(true);
      }}
      className={cn("flex w-full cursor-pointer items-center text-left select-none hover:bg-zinc-800/60 hover:text-zinc-200 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-400",
        onPointerDown && "cursor-grab",
        !compactMetadata && (item.archived ? "text-zinc-500" : "text-zinc-400"),
        style ? "gap-1" : "h-[22px] gap-1.5 pr-3", !style && (grouped ? "pl-7" : "pl-2"), (wrap || computerName) && "py-1")}>
      {!computerName && (!style || !grouped) && brand}
      {computerName ? (
        <span id={id + "-text"} className="flex min-w-0 flex-1 flex-col leading-tight">
          <span id={id + "-name"} className={cn(wrap ? "break-all whitespace-normal" : "truncate")}>{title}</span>
          <span id={id + "-computer"} className="mt-0.5 flex min-w-0 items-center gap-1 text-[0.85em] font-normal text-zinc-400">
            {brand}
            <Monitor id={id + "-computer-icon"} size="0.92em" className="shrink-0" aria-hidden />
            <span id={id + "-computer-name"} className="truncate">{computerName}</span>
          </span>
        </span>
      ) : (
        <span id={id + "-name"} className={cn("min-w-0 flex-1", wrap ? "break-all whitespace-normal" : "truncate")}>{title}</span>
      )}
      {item.archived && (compactMetadata ? (
        <CircleX id={id + "-closed"} size="0.92em" role="img" aria-label="Closed" className="shrink-0 text-zinc-500" />
      ) : (
        <span id={id + "-closed"} className={cn("shrink-0 text-zinc-600", style && "text-[10px]")}>Closed</span>
      ))}
      {!style && item.updatedAt && <span id={id + "-time"} className="shrink-0 text-zinc-600">{relativeTime(item.updatedAt, compactMetadata)}</span>}
      <Cloud id={id + "-synced"} size="1.08em" className="shrink-0 text-sky-400" />
    </button>
  );
}

export function SavedChatDialog({ id, item, project, enabled, activate, onDelete, close }: Selection & { id: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [chat, setChat] = useState<PortableTranscript | undefined>(item.messages.length ? item : undefined);
  const [parent, setParent] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"continue" | "delete">();
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let disposed = false;
    async function load() {
      const { path } = await transcriptSettings();
      const chats = await agentTranscripts(project, [], undefined, undefined, path);
      const match = chats.find(c => c.projectId === item.projectId && c.id === item.id && c.agent === item.agent);
      if (!match?.messages.length) throw new Error("This conversation is no longer available.");
      if (!disposed) {
        setChat(match);
        if (match.parentId) setParent(chats.find(c => c.id === match.parentId)?.title || "a shared chat");
      }
    }
    if (!item.messages.length) void load().catch(reason => { if (!disposed) setError(messageOf(reason)); });
    return () => { disposed = true; node.close(); };
  }, [project, item]);

  async function run(action: NonNullable<typeof busy>) {
    if (!chat || busy) return;
    setBusy(action);
    setError("");
    try {
      if (action === "delete") {
        const { path } = await transcriptSettings();
        await agentTranscripts(project, [], undefined, undefined, path, chat.id);
        onDelete?.();
      } else {
        if (activate && !(await activate())) throw new Error("Could not open the project.");
        if (useAgents.getState().project !== project) throw new Error("Open this project to continue.");
        const name = continueTranscript(project, chat);
        if (!name) throw new Error("Could not open the chat in this project.");
        useEditor.getState().openAgent(chat.agent, name);
      }
      close();
    } catch (reason) {
      setError(messageOf(reason));
      setBusy(undefined);
    }
  }

  const disabled = !!busy || !enabled || !chat;
  const button = "rounded px-3 py-1.5 text-xs font-medium disabled:opacity-50";
  return (
    <dialog id={id} ref={dialog} aria-labelledby={id + "-title"} onCancel={event => { event.preventDefault(); if (!busy) close(); }}
      className="m-auto max-h-[85vh] w-[min(42rem,92vw)] rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200 shadow-xl backdrop:bg-black/60 open:flex open:flex-col">
      <header id={id + "-header"} className="border-b border-zinc-800 px-5 py-3">
        <h2 id={id + "-title"} className="line-clamp-2 font-semibold wrap-anywhere">{item.title || "Untitled chat"}</h2>
        <p id={id + "-meta"} className="text-xs text-zinc-400">{[item.agent, item.sourceDevice, item.updatedAt && absoluteTime(item.updatedAt)].filter(Boolean).join(" · ")}</p>
        {parent && <p id={id + "-parent"} className="truncate text-xs text-zinc-400">Continued from {parent}</p>}
        {!!item.runningOn?.length && <p id={id + "-running"} className="text-xs text-amber-300">Running on {item.runningOn.join(", ")}</p>}
      </header>
      <div id={id + "-messages"} tabIndex={0} className="min-h-0 space-y-4 overflow-y-auto px-5 py-4 text-sm select-text">
        {!chat && !error && <p id={id + "-loading"}>Loading conversation…</p>}
        {chat?.messages.map((message, index) => (
          <div id={id + "-message-" + index} key={index}>
            <p id={id + "-role-" + index} className={cn("mb-1 text-xs font-semibold capitalize", message.role === "user" ? "text-sky-300" : "text-violet-300")}>{message.role}</p>
            <AgentMarkdown id={id + "-text-" + index} project={project} user={message.role === "user"} source={message.text} />
          </div>
        ))}
        {chat && onDelete && !item.title.endsWith(" (conflict)") && <details id={id + "-details"} className="text-xs text-zinc-400">
          <summary id={id + "-more"} className="cursor-pointer">Sharing details</summary>
          {!!chat.receivedBy?.length && <p id={id + "-seen"}>Received by {chat.receivedBy.join(", ")}</p>}
          <button id={id + "-delete"} type="button" disabled={!!busy} className="py-2 text-red-300"
            onClick={() => confirmDelete ? void run("delete") : setConfirmDelete(true)}>
            {confirmDelete ? "Confirm deletion on all computers" : "Delete shared copy"}
          </button>
        </details>}
      </div>
      {error && <p id={id + "-error"} role="alert" className="px-5 py-2 text-xs text-red-300">{error}</p>}
      {!enabled && <p id={id + "-disabled"} className="px-5 py-2 text-xs text-amber-300">Open the project and enable {item.agent} to continue.</p>}
      <footer id={id + "-actions"} className="flex flex-wrap justify-end gap-2 border-t border-zinc-800 px-5 py-3">
        <button id={id + "-cancel"} type="button" disabled={!!busy} onClick={close} className={cn(button, "hover:bg-zinc-800")}>Cancel</button>
        <button id={id + "-continue"} type="button" disabled={disabled} onClick={() => void run("continue")}
          className={cn(button, "bg-sky-700 text-white hover:bg-sky-600")}>Open chat</button>
      </footer>
    </dialog>
  );
}
