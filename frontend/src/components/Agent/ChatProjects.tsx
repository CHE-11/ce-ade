import { useRef, useState } from "react";
import { Folders, Plus, X } from "lucide-react";
import { chatProjects, includeProjects, saveChatProjects, scopeKey, useProjectScopeRevision } from "../../lib/chat-projects";
import { sameProject } from "../../lib/paths";
import { useProjects } from "../../lib/stores/projects";
import { useSettings } from "../../lib/stores/settings";

export function ChatProjects({ id, project, agent, session, running }: {
  id: string; project: string; agent: string; session: string; running: boolean;
}) {
  useProjectScopeRevision();
  const projects = useProjects(s => s.projects);
  const mode = useSettings(s => s.agents.permissionMode);
  const primary = projects.find(p => p.localPath && sameProject(p.path, project));
  const key = scopeKey(project, agent, session);
  const rows = chatProjects(key);
  const [query, setQuery] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!primary && !rows.length) return null;
  const available = projects.filter(p => p.localPath && !sameProject(project, p.path) &&
    !rows.some(row => row.id === p.id || sameProject(row.path, p.path)) &&
    (p.name + " " + p.path).toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div id={id} className="px-2 pt-1">
      <button id={id + "-toggle"} ref={trigger} type="button" popoverTarget={id + "-panel"}
        onClick={() => {
          const rect = trigger.current!.getBoundingClientRect();
          const style = panel.current!.style;
          style.left = Math.max(4, Math.min(rect.left, innerWidth - 344)) + "px";
          style.bottom = Math.max(4, Math.min(innerHeight - rect.top + 4, innerHeight * 0.4)) + "px";
          setQuery("");
        }}
        className="flex h-6 items-center gap-1 rounded px-1 text-xs text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:outline-sky-500">
        <Folders id={id + "-icon"} size={13} />{rows.length ? `${rows.length + 1} projects` : "Add project"}
      </button>
      <div id={id + "-panel"} ref={panel} popover="auto" aria-label="Projects in this chat"
        className="fixed inset-auto m-0 max-h-[58vh] w-[340px] max-w-[96vw] overflow-auto rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-xs text-zinc-200 shadow-xl">
        <div id={id + "-primary"} title={project} className="flex gap-2 px-1 py-2 font-medium">
          <span id={id + "-name"} className="min-w-0 flex-1 truncate">{primary?.name || project}</span> Primary
        </div>
        {rows.map((row, i) => {
          const p = projects.find(p => p.localPath && p.id === row.id && sameProject(p.path, row.path));
          const label = p?.name || "Unavailable";
          const prefix = id + "-" + i;
          return <div id={prefix} key={row.id} className="flex items-center gap-1 py-1">
            <span id={prefix + "-label"} title={row.path} tabIndex={0} className="min-w-0 flex-1 truncate px-1 focus:whitespace-normal focus:break-all">{label}
              <span id={prefix + "-path"} className="block truncate text-[11px] text-zinc-400">{row.path}</span>
            </span>
            <select id={prefix + "-access"} aria-label={label + " access"} value={row.access} disabled={!p}
              className="rounded bg-zinc-800 p-1" onChange={e => saveChatProjects(key, rows.map(item =>
                item === row ? { ...item, access: e.target.value === "edit" ? "edit" : "read" } : item))}>
              <option id={prefix + "-read"} value="read">Read</option>
              <option id={prefix + "-edit"} value="edit">Edit</option>
            </select>
            <button id={prefix + "-remove"} type="button" title={"Remove " + label} aria-label={"Remove " + label}
              className="rounded p-1 hover:bg-zinc-800" onClick={() => saveChatProjects(key, rows.filter(item => item !== row))}>
              <X id={prefix + "-x"} size={14} />
            </button>
          </div>;
        })}
        <p id={id + "-hint"} className="px-1 py-2 text-zinc-400">
          {running && "Changes apply next turn. "}Access follows security mode ({mode}). Providers may require approval.
        </p>
        <input id={id + "-search"} aria-label="Find a project" placeholder="Find a project" value={query}
          onChange={e => setQuery(e.target.value)} className="mb-1 w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1.5" />
        {available.map(p => <button id={id + "-add-" + p.id} type="button" key={p.id} title={p.path}
          className="flex w-full items-center gap-2 rounded p-1.5 text-left hover:bg-zinc-800"
          onClick={() => { includeProjects(project, agent, session, [p]); setQuery(""); }}>
          <Plus id={id + "-plus-" + p.id} size={13} />
          <span id={id + "-candidate-" + p.id} className="min-w-0 truncate">{p.name} · {p.path}</span>
        </button>)}
        {!available.length && <p id={id + "-empty"} className="p-2 text-zinc-400">No other matching local projects</p>}
      </div>
    </div>
  );
}
