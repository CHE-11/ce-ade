import { ChevronRight, ChevronsDownUp, ChevronsUpDown, Folder, Settings, Store, X } from "lucide-react";
import { keybindingLabel } from "@/lib/commands";
import { shortcutBinding } from "@/lib/shortcuts";
import { useEditor } from "@/lib/stores/editor";
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { panelSkills, skillTree, type SkillNode } from "@/lib/skill-tree";
import { cn } from "@/lib/cn";
import { slashCommands } from "@/lib/agent-slash";
import { useSettings } from "@/lib/stores/settings";
import { CHAT_TOOLS_WIDTH } from "@/lib/stores/chat-mode";
import type { Skill } from "@/lib/stores/skills";
import { observeResize } from "@/lib/observe-resize";
import { AiChatSettings } from "../Settings/AiChatSettings";
import { SkillMarketDialog } from "../Panels/SkillsAndPlugingsPanel/SkillMarketDialog";
import { Splitter } from "../Splitter";

export type ChatTool = "skills" | "models";

export function ChatModeSettingsButton() {
  const binding = useSettings(s => shortcutBinding("settings", s.keybindings));
  return <button id="chat-open-settings" aria-label="Settings"
    title={binding ? `Settings (${keybindingLabel(binding)})` : "Settings"}
    className="rounded-md p-2 text-zinc-400 hover:bg-zinc-800 hover:text-white"
    onClick={() => useEditor.getState().openSettings("app")}>
    <Settings id="chat-settings-icon" size={20} strokeWidth={1.5} />
  </button>;
}

function Models() {
  const value = useSettings(s => s.aiChat);
  const [error, setError] = useState<string | null>(null);
  return <AiChatSettings modelsOnly busy={false} value={value} error={error}
    onChange={next => void useSettings.getState().saveAiChat(next).catch(e => setError(String(e)))} />;
}

type FullTools = {
  local?: false;
  skills: Skill[];
  refresh: () => void;
  insert?: (command: string) => void;
};

type Props = {
  tool: ChatTool | null;
  show: (tool: ChatTool | null) => void;
  width: number;
  resize: (width: number) => void;
} & ({ local: true } | FullTools);

function Library({ skills, insert, refresh }: Pick<FullTools, "skills" | "insert" | "refresh">) {
  const [query, setQuery] = useState("");
  const [market, setMarket] = useState(false);
  const commands = useMemo(() => new Map(slashCommands(skills)
    .filter(command => command.skillId).map(command => [command.skillId, command.id])), [skills]);
  const term = query.trim().toLowerCase();
  const matches = panelSkills(skills).filter(skill => skill.hasSkillFile &&
    [skill.name, skill.description, skill.folder].join(" ").toLowerCase().includes(term));
  const tree = skillTree(matches);
  const [expanded, setExpanded] = useState(new Set<string>());
  const [searchExpanded, setSearchExpanded] = useState<Set<string> | null>(null);
  const open = term ? searchExpanded : expanded;
  const setOpen = term ? setSearchExpanded : setExpanded;
  const paths: string[] = [];
  function collectFolders(node: SkillNode) {
    if (node.kind === "folder") {
      paths.push(node.path);
      node.children.forEach(collectFolders);
    }
  }
  tree.forEach(collectFolders);
  const isOpen = (path: string) => open === null || open.has(path);
  return <>
    <div id="mode-library-head" className="flex items-center justify-between gap-2 py-3">
      <h3 id="mode-library-title" className="text-sm font-medium">Skill Library</h3>
      <button id="mode-market" onClick={() => setMarket(true)} className="flex items-center gap-1.5 rounded border border-zinc-700 px-2 py-1.5 text-xs hover:bg-zinc-800">
        <Store id="mode-market-icon" size={14} />Marketplace
      </button>
    </div>
    <div id="mode-library-filter" className="mb-2 flex items-center gap-1">
      <input id="mode-library-search" type="search" value={query} onChange={e => {
        setQuery(e.target.value);
        setSearchExpanded(null);
      }} aria-label="Filter Skill Library" placeholder="Filter skills" className="min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5 text-xs focus:border-sky-500" />
      <button id="mode-library-expand" title="Expand all folders" aria-label="Expand all folders"
        disabled={paths.every(isOpen)} onClick={() => setOpen(new Set(paths))}
        className="rounded p-1 hover:bg-zinc-800 disabled:opacity-40">
        <ChevronsUpDown id="mode-library-expand-icon" size={15} />
      </button>
      <button id="mode-library-collapse" title="Collapse all folders" aria-label="Collapse all folders"
        disabled={!paths.some(isOpen)} onClick={() => setOpen(new Set())}
        className="rounded p-1 hover:bg-zinc-800 disabled:opacity-40">
        <ChevronsDownUp id="mode-library-collapse-icon" size={15} />
      </button>
    </div>
    {!matches.length && <p id="mode-library-empty" className="py-3 text-xs text-zinc-400">{query ? "No matching skills." : "Browse the marketplace or import a local skill."}</p>}
    {tree.map(function renderNode(node: SkillNode): ReactNode {
      if (node.kind === "folder") {
        const id = `mode-library-folder-${encodeURIComponent(node.path)}`;
        const shown = isOpen(node.path);
        return <div id={id} key={id}>
          <button id={`${id}-toggle`} aria-expanded={shown} title={node.path}
            onClick={() => {
              const next = new Set(open ?? paths);
              if (shown) next.delete(node.path);
              else next.add(node.path);
              setOpen(next);
            }}
            className="flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-[13px] text-zinc-300 hover:bg-zinc-800 focus-visible:outline-sky-500">
            <ChevronRight id={`${id}-arrow`} size={13} className={cn("shrink-0 text-zinc-500", shown && "rotate-90")} />
            <Folder id={`${id}-icon`} size={14} className="shrink-0 text-zinc-400" />
            <span id={`${id}-name`} className="truncate">{node.name}</span>
          </button>
          {shown && <div id={`${id}-children`} className="ml-4 border-l border-zinc-800">{node.children.map(renderNode)}</div>}
        </div>;
      }
      const { skill } = node;
      const index = encodeURIComponent(skill.folder);
      const command = commands.get(skill.id);
      return <button id={`mode-library-skill-${index}`} key={skill.id}
        disabled={!insert || !command} onClick={() => command && insert?.(command)}
        title={skill.error || (!insert ? "Open a chat to insert a skill" : `Insert /${command}\n${skill.description}`)}
        className="block w-full rounded-md p-2 text-left hover:bg-zinc-800 focus-visible:outline-sky-500 disabled:opacity-60">
        <span id={`mode-library-name-${index}`} className="block break-words text-sm">{skill.name || skill.folder}</span>
        <span id={`mode-library-detail-${index}`} className="line-clamp-3 text-xs leading-5 text-zinc-400">{skill.description || skill.folder}</span>
      </button>;
    })}
    {market && <SkillMarketDialog project={null} skills={skills} libraryOnly sid={id => `mode-${id}`} onClose={() => { setMarket(false); refresh(); }} />}
  </>;
}

export function ChatModeRail(props: Props) {
  const { tool, show, width, resize } = props;
  const left = tool === "skills";
  const pane = useRef<HTMLDivElement>(null);
  const [maxWidth, setMaxWidth] = useState(CHAT_TOOLS_WIDTH.max);
  const open = tool !== null;
  useLayoutEffect(() => {
    const workspace = pane.current?.parentElement;
    if (!open || !workspace) return;
    const update = () => {
      const reserved = window.matchMedia("(min-width: 80rem)").matches ? 480 : 0;
      const railWidth = workspace.querySelector("#chat-left-rail, #chat-local-rail")?.clientWidth ?? 0;
      setMaxWidth(Math.max(1, Math.min(CHAT_TOOLS_WIDTH.max, workspace.clientWidth - railWidth - reserved - 1)));
    };
    update();
    return observeResize(workspace, update);
  }, [open]);
  const minWidth = Math.min(CHAT_TOOLS_WIDTH.min, maxWidth);
  const panelWidth = Math.min(width, maxWidth);

  if (!tool) return null;
  return <div id="chat-tools-pane" ref={pane} className={cn("absolute inset-y-0 z-10 flex shrink-0 shadow-xl xl:static",
    left ? "left-11 flex-row-reverse" : "right-0")}>
      <Splitter id="chat-tools-resize" orientation="vertical" invert={!left}
        label={left ? "Resize skills sidebar" : "Resize right sidebar"} size={panelWidth} min={minWidth} max={maxWidth}
        onResize={resize} onReset={() => resize(CHAT_TOOLS_WIDTH.default)} />
      <aside id="chat-tools" style={{ width: panelWidth }} className="flex min-w-0 flex-col overflow-hidden bg-chrome">
      <div id="chat-tools-header" className="flex h-10 shrink-0 items-center justify-between border-b border-zinc-800 px-3">
        <h2 id="chat-tools-title" className="text-sm font-medium">{left ? "Skills" : "Chat Models"}</h2>
        <button id="chat-tools-close" aria-label="Close panel" onClick={() => show(null)} className="rounded p-1 hover:bg-zinc-800"><X id="chat-tools-x" size={15} /></button>
      </div>
      <div id="chat-tools-body" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {tool === "models" && <Models />}
        {!props.local && left && <Library skills={props.skills} refresh={props.refresh} insert={props.insert} />}
      </div>
      </aside>
    </div>;
}
