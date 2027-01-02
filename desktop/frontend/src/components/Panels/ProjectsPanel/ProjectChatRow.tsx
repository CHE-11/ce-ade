import { ChevronRight, Monitor, Network, Sparkles } from "lucide-react";
import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { cn } from "../../../lib/cn";
import { domId } from "../../../lib/tree";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import type { ProjectsTreeView } from "./projects-tree-view";

type Props = Pick<HTMLAttributes<HTMLDivElement>, "onPointerDown" | "onContextMenu" | "onKeyDown" | "className"> & {
  id: string;
  chatKey?: string;
  parentId?: string;
  firstChildId?: string;
  level?: number;
  progress?: import("../../../../../types/agents").AgentSession["orchestration"];
  team?: { open: boolean; count: number; running: number; attention: boolean; toggle: (open: boolean) => void };
  agent: string;
  label: string;
  computerName?: string;
  title?: string;
  focused: boolean;
  editing?: boolean;
  view: Pick<ProjectsTreeView, "chatDetails" | "alternatingRows">;
  style: CSSProperties;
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

export const CHAT_ICONS_HOVER_CLASS =
  "pointer-events-none absolute right-0 size-0 overflow-hidden opacity-0 group-hover/chat:pointer-events-auto group-hover/chat:static group-hover/chat:size-auto group-hover/chat:overflow-visible group-hover/chat:opacity-100 focus-within:pointer-events-auto focus-within:static focus-within:size-auto focus-within:overflow-visible focus-within:opacity-100";

export function ProjectChatRow({
  id, chatKey, team, parentId, firstChildId, level, progress, agent, label, computerName, title, focused, editing, view, style,
  onOpen, onPointerDown, onContextMenu, onKeyDown, className, children, actions, status,
}: Props) {
  const part = (name: string) => chatKey ? domId(`project-chat-${name}`, chatKey) : `${id}-${name}`;
  const showComputer = !!computerName && !editing;
  const iconClass = showComputer ? "mr-0.5 size-[0.8em]" : "size-[0.92em]";
  const brand = team ? <Network id={part("icon")} size="0.95em" className="shrink-0" /> : hasAgentBrand(agent)
    ? <AgentBrandIcon id={part("icon")} agent={agent} className={iconClass} />
    : <Sparkles id={part("icon")} className={cn("shrink-0 text-violet-300", iconClass)} />;
  return (
    <div
      id={id}
      role="treeitem"
      aria-selected={focused}
      aria-level={team || parentId ? level : undefined}
      aria-expanded={team?.count ? team.open : undefined}
      data-chat-order={onKeyDown ? chatKey : undefined}
      aria-keyshortcuts={onKeyDown ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
      tabIndex={editing ? -1 : 0}
      title={editing ? undefined : title ?? (computerName ? `${label} · ${computerName}` : label)}
      onPointerDown={onPointerDown}
      onClick={editing ? undefined : onOpen}
      onContextMenu={onContextMenu}
      onKeyDown={(event) => {
        if (editing || event.target !== event.currentTarget) return;
        if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          const target = event.key === "ArrowLeft" ? parentId : event.key === "ArrowRight" && team?.open ? firstChildId : undefined;
          if (target) {
            event.preventDefault(); event.stopPropagation();
            document.getElementById(target)?.focus();
            return;
          }
          if (team?.count && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
            event.preventDefault(); event.stopPropagation(); team.toggle(event.key === "ArrowRight"); return;
          }
        }
        onKeyDown?.(event);
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onOpen();
      }}
      className={cn(
        "group/chat relative flex w-full cursor-pointer items-center gap-1 text-left focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sky-400",
        chatBackground(view.alternatingRows),
        (view.chatDetails || computerName) && "py-1",
        focused ? "font-bold text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
        className,
      )}
      style={style}
    >
      {team && team.count > 0 && <button id={part("toggle")} type="button" aria-expanded={team.open} aria-label={`${team.open ? "Collapse" : "Expand"} ${label}`}
        onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); team.toggle(!team.open); }} className="shrink-0 rounded hover:bg-zinc-700 focus-visible:ring-1 focus-visible:ring-sky-400">
        <ChevronRight size="1em" className={team.open ? "rotate-90" : undefined}/>
      </button>}
      {!showComputer && brand}
      {!editing && (computerName ? (
        <span id={part("text")} className="flex min-w-0 flex-1 flex-col leading-tight">
          <span
            id={chatKey ? part("name") : part("label")}
            className={cn(view.chatDetails ? "break-all whitespace-normal" : "truncate", focused && "underline decoration-zinc-100 underline-offset-2")}
          >
            {label}
          </span>
          <span id={part("computer")} className="mt-0.5 flex min-w-0 items-center gap-1 text-[0.85em] font-normal text-zinc-400">
            {brand}
            <Monitor id={part("computer-icon")} size="0.92em" className="shrink-0" aria-hidden />
            <span id={part("computer-name")} className="truncate">{computerName}</span>
          </span>
        </span>
      ) : (
        <span
          id={chatKey ? part("name") : part("label")}
          className={cn("min-w-0 flex-1", view.chatDetails ? "break-all whitespace-normal" : "truncate", focused && "underline decoration-zinc-100 underline-offset-2")}
        >
          {label}
        </span>
      ))}
      {progress && !editing ? <span id={part("progress")} title={`${progress.phase} · ${team?.running ?? 0} active · ${progress.reviewed}/${progress.total} reviewed`}
        className={cn("max-w-[45%] shrink-0 truncate text-[0.9em] tabular-nums first-letter:uppercase", (team?.attention || ["failed", "blocked", "interrupted"].includes(progress.phase)) && "text-amber-400")}>
        {team?.attention && "! "}{progress.phase === "submitted" ? "In review" : progress.phase}{progress.total > 0 && ` ${progress.reviewed}/${progress.total}`}
      </span> : team && team.count > 0 && <span title={`${team.running} running · ${team.count} conversations`} className={cn("shrink-0 text-[0.9em] tabular-nums", team.attention && "text-amber-400")}>{team.attention ? "! " : ""}{team.running ? `${team.running} active` : team.count}</span>}
      {children}
      {(actions || status) && (
        <div id={part("icons")} className={cn("flex shrink-0 items-center gap-1", !status && CHAT_ICONS_HOVER_CLASS)}>
          {actions}
          {status && (
            <span id={part("status-slot")} className="grid size-(--projects-icon-slot) shrink-0 place-items-center">
              {status}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
