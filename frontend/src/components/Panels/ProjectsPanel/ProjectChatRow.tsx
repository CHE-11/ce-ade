import { Monitor, Sparkles } from "lucide-react";
import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { cn } from "../../../lib/cn";
import { domId } from "../../../lib/tree";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import type { ProjectsTreeView } from "./projects-tree-view";

type Props = Pick<HTMLAttributes<HTMLDivElement>, "onPointerDown" | "onContextMenu"> & {
  id: string;
  chatKey?: string;
  agent: string;
  label: string;
  title?: string;
  focused: boolean;
  editing?: boolean;
  view: Pick<ProjectsTreeView, "chatDetails" | "alternatingRows">;
  style: CSSProperties;
  computer?: string;
  onOpen: () => void;
  children?: ReactNode;
  actions?: ReactNode;
  status: ReactNode;
};

export function chatBackground(alternating: boolean) {
  return alternating
    ? "odd:bg-zinc-800/15 even:bg-zinc-800/40 odd:hover:bg-zinc-800/75 even:hover:bg-zinc-800/75"
    : "hover:bg-zinc-800/60";
}

export function ProjectChatRow({
  id, chatKey, agent, label, title, focused, editing, view, style, computer,
  onOpen, onPointerDown, onContextMenu, children, actions, status,
}: Props) {
  const part = (name: string) => chatKey ? domId(`project-chat-${name}`, chatKey) : `${id}-${name}`;
  return (
    <div
      id={id}
      role="treeitem"
      aria-selected={focused}
      tabIndex={editing ? -1 : 0}
      title={editing ? undefined : title ?? label}
      onPointerDown={onPointerDown}
      onClick={editing ? undefined : onOpen}
      onContextMenu={onContextMenu}
      onKeyDown={(event) => {
        if (editing || event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        onOpen();
      }}
      className={cn(
        "group/chat flex w-full cursor-pointer items-center gap-1 text-left focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-400",
        chatBackground(view.alternatingRows),
        view.chatDetails && "py-1",
        focused ? "font-bold text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
      )}
      style={style}
    >
      {hasAgentBrand(agent) ? (
        <AgentBrandIcon id={part("icon")} agent={agent} className="size-[0.92em] shrink-0" />
      ) : (
        <Sparkles id={part("icon")} size="0.92em" className="shrink-0 text-violet-300" />
      )}
      {!editing && (
        <span
          id={chatKey ? part("name") : part("label")}
          className={cn("min-w-0 flex-1", view.chatDetails ? "break-all whitespace-normal" : "truncate", focused && "underline decoration-zinc-100 underline-offset-2")}
        >
          {label}
        </span>
      )}
      {children}
      <div id={part("icons")} className="flex shrink-0 items-center gap-1">
        {actions}
        {computer && (
          <span id={part("computer")} role="img" aria-label={computer} title={computer}
            className="grid size-(--projects-icon-slot) place-items-center text-emerald-400">
            <Monitor id={part("computer-icon")} size="0.92em" aria-hidden="true" />
          </span>
        )}
        <span id={part("status-slot")} className="grid size-(--projects-icon-slot) place-items-center">
          {status}
        </span>
      </div>
    </div>
  );
}
