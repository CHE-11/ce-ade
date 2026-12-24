import { Combobox } from "@/components/Combobox";
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Folder, Plus, Search, TreePine } from "lucide-react";
import type { WorktreeCheckout } from "../../../../types/git";
import { agentSessions, ensureAgentSession, setSessionWorktree } from "../../lib/agent-client";
import { createWorktree, discoverRepos, listWorktrees } from "../../lib/git-client";
import { joinPath, relativeTo, sameProject } from "../../lib/paths";
import { sessionKey, useAgents } from "../../lib/stores/agents";
import { collectRepos } from "../../lib/tree";

const item = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-sky-500 disabled:opacity-50";
const field = "h-7 w-full rounded border border-zinc-700 bg-zinc-900 px-2 outline-sky-500";

export function ChatWorktree({ id, project, agent, session, recordId: pinned, running }: {
  id: string; project: string; agent: string; session: string; recordId: string | null; running: boolean;
}) {
  const listed = useAgents(s => s.project === project && s.active.agent === agent
    ? s.sessions.find(row => row.name === session && (!pinned || row.recordId === pinned)) : undefined);
  const [resolved, setResolved] = useState<typeof listed>();
  useEffect(() => {
    if (listed) return;
    let active = true;
    void agentSessions(project, agent).then(rows => {
      if (active) setResolved(rows.find(row => row.name === session && (!pinned || row.recordId === pinned)));
    }).catch(() => { /* Retry on selection so a temporary lookup failure doesn't lock the picker. */ });
    return () => { active = false; };
  }, [project, agent, session, pinned, listed]);
  const saved = listed ?? resolved;
  const recordId = pinned ?? saved?.recordId;
  const cwd = saved?.cwd;
  const selected = cwd && !sameProject(cwd, project) ? cwd : null;
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [repos, setRepos] = useState<string[]>([]);
  const [repo, setRepo] = useState("");
  const [rows, setRows] = useState<WorktreeCheckout[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const locked = running;
  const hint = running ? "Switch worktrees after this turn" :
    "Git worktree · " + (selected || project);

  async function load(relative?: string) {
    setBusy("Loading worktrees…");
    setError("");
    setRows([]);
    try {
      if (!relative) {
        const paths = collectRepos(await discoverRepos(project)).map(node => relativeTo(project, node.path))
          .filter(path => path !== null).map(path => path || ".");
        setRepos(paths);
        relative = paths.includes(repo) ? repo : paths[0];
      }
      setRepo(relative || "");
      if (relative) setRows(await listWorktrees(project, relative));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }

  async function select(path: string | null, data?: FormData) {
    if (locked || busy) return;
    setError("");
    setBusy(data ? "Creating worktree…" : "Switching…");
    let created = false;
    try {
      const simple = useAgents.getState().states[sessionKey(agent, session)]?.workMode === "simple";
      const target = recordId ? saved : (await agentSessions(project, agent)).find(row => row.name === session)
        ?? await ensureAgentSession(project, agent, session, simple);
      const id = recordId ?? target?.recordId;
      if (!id) throw new Error("Reopen the chat to select a worktree.");
      if (data) {
        const folder = String(data.get("folder")).trim();
        await createWorktree(project, repo, folder, String(data.get("branch")).trim(), data.has("existing") ? null : "HEAD");
        path = joinPath(project, folder);
        created = true;
        setCreating(false);
      }
      await setSessionWorktree(project, agent, session, id, path);
      if (target) setResolved({ ...target, cwd: path ?? project });
      if (useAgents.getState().project === project) await useAgents.getState().refreshSessions();
      if (panel.current?.matches(":popover-open")) {
        panel.current.hidePopover();
        trigger.current?.focus();
      }
    } catch (e) {
      setError((created ? "Created the worktree. Refresh to select it. " : "") + String(e));
    } finally {
      setBusy("");
    }
  }

  const matches = rows.filter(row => !row.main && !sameProject(row.path, project) &&
    (row.branch + " " + row.path).toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div id={id} className="ml-auto min-w-0 max-w-[45%]">
      <button id={id + "-toggle"} ref={trigger} type="button" popoverTarget={id + "-panel"}
        title={hint} aria-label={hint} aria-haspopup="dialog" aria-expanded={open} disabled={locked || !!busy && !open}
        className={"flex h-6 max-w-full items-center gap-1 rounded px-1 hover:bg-zinc-800 focus-visible:outline-sky-500 disabled:opacity-50 " +
          (selected ? "text-sky-400" : "text-zinc-400 hover:text-zinc-100")}
        onClick={() => {
          const r = trigger.current!.getBoundingClientRect();
          const above = r.top >= innerHeight - r.bottom;
          Object.assign(panel.current!.style, {
            right: Math.max(4, Math.min(innerWidth - r.right, innerWidth - 344)) + "px",
            bottom: above ? innerHeight - r.top + 4 + "px" : "auto",
            top: above ? "auto" : r.bottom + 4 + "px",
            maxHeight: Math.max(r.top, innerHeight - r.bottom) - 8 + "px",
          });
        }}>
        <TreePine id={id + "-icon"} size={14} className="shrink-0" />
        {selected && <span id={id + "-name"} className="truncate text-xs">{selected.split(/[\\/]/).at(-1)}</span>}
        <ChevronDown id={id + "-arrow"} size={12} className="shrink-0" />
      </button>
      <div id={id + "-panel"} ref={panel} popover="auto" role="dialog" aria-label="Git worktree"
        className="fixed inset-auto m-0 w-[340px] max-w-[96vw] overflow-auto rounded-lg border border-zinc-700 bg-zinc-900 text-xs text-zinc-200 shadow-xl"
        onToggle={event => {
          setOpen(event.newState === "open");
          if (event.newState === "open") {
            setQuery("");
            void load();
            requestAnimationFrame(() => panel.current?.querySelector("input")?.focus());
          }
        }}
        onKeyDown={event => {
          event.stopPropagation();
          if (creating || event.target instanceof HTMLElement && event.target.matches('[role="combobox"]')) return;
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, button:enabled"));
          const i = items.indexOf(document.activeElement as HTMLElement);
          items[(i + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
        }}>
        {repos.length > 1 && <Combobox id={id + "-repo"} aria-label="Repository" value={repo} disabled={!!busy || creating}
          className="w-full" onValueChange={picked => void load(picked)}>
          {repos.map(path => <option key={path} value={path}>{path === "." ? "Project repository" : path}</option>)}
        </Combobox>}
        {creating ? (
          <form id={id + "-form"} className="grid gap-2 p-3" onSubmit={e => {
            e.preventDefault();
            void select(null, new FormData(e.currentTarget));
          }}>
            <strong className="font-medium">Create worktree</strong>
            <input autoFocus className={field} required name="branch" aria-label="Branch" placeholder="Branch name" />
            <label className="flex items-center gap-2"><input type="checkbox" name="existing" />Use existing local branch</label>
            <input className={field} required name="folder" aria-label="New project-relative folder" placeholder="New folder inside project" />
            <div className="flex justify-end gap-2">
              <button type="button" disabled={!!busy} onClick={() => setCreating(false)}>Cancel</button>
              <button type="submit" disabled={locked || !!busy || !repo} className="rounded bg-sky-700 px-2 py-1 text-white disabled:opacity-50">Create and use</button>
            </div>
          </form>
        ) : <>
          <div className="flex items-center gap-2 border-b border-zinc-800 px-3 text-zinc-400">
            <Search size={14} />
            <input id={id + "-filter"} role="combobox" aria-expanded={open} aria-controls={id + "-list"} aria-label="Find a worktree"
              className="h-9 min-w-0 flex-1 bg-transparent text-zinc-100 outline-none" placeholder="Find a worktree" value={query}
              onChange={e => setQuery(e.target.value)} onKeyDown={e => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) panel.current?.querySelector<HTMLButtonElement>("[data-checkout]:enabled")?.click();
              }} />
          </div>
          <div id={id + "-list"} role="listbox" aria-label="Working directory" className="max-h-[36vh] overflow-y-auto p-1">
            <button id={id + "-root"} type="button" role="option" aria-selected={!selected} className={item} disabled={locked || !!busy}
              onClick={() => void select(null)}><Folder size={14} />Project folder{!selected && <Check size={14} className="ml-auto" />}</button>
            {matches.map((row, i) => {
              const active = !!selected && sameProject(row.path, selected);
              const reason = row.external ? "Outside project" : row.missing || row.prunable !== null ? "Unavailable" : "";
              return <button id={id + "-option-" + i} key={row.path} type="button" data-checkout role="option" aria-selected={active}
                title={row.path} disabled={locked || !!busy || !!reason} className={item} onClick={() => void select(row.path)}>
                <TreePine size={14} className="shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{row.branch || row.head.slice(0, 8)}</span>
                  <span className="block truncate text-zinc-400">{relativeTo(project, row.path) || row.path}</span>
                </span>
                {reason || (active && <Check size={14} />)}
              </button>;
            })}
            {!matches.length && !busy && !error && <p className="p-2 text-zinc-400">{repo ? "No matching linked worktrees" : "No Git repositories found"}</p>}
          </div>
          <div className="border-t border-zinc-800 p-1">
            <button id={id + "-create"} type="button" disabled={locked || !!busy || !repo} className={item}
              onClick={() => setCreating(true)}><Plus size={14} />Create worktree</button>
          </div>
        </>}
        {busy && <p role="status" className="px-3 py-2 text-zinc-400">{busy}</p>}
        {error && <p role="alert" className="break-words px-3 py-2 text-red-400">{error}{" "}
          {!creating && <button type="button" className="underline" onClick={() => void load()}>Refresh</button>}</p>}
      </div>
    </div>
  );
}
