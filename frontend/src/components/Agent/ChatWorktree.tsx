import { useWorktreeProject } from "../../lib/use-worktree-project";
import { memo, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Folder, Plus, Search, Sparkles, TreePine } from "lucide-react";
import type { WorktreeCheckout } from "../../../../types/git";
import { agentSessions, ensureAgentSession, setSessionWorktree } from "../../lib/agent-client";
import { createWorktree, listWorktrees } from "../../lib/git-client";
import { fileName, relativeTo, sameProject } from "../../lib/paths";
import { sessionKey, useAgents } from "../../lib/stores/agents";
import { useSettings } from "../../lib/stores/settings";
import { generateWorktreeNames } from "../../lib/ai-chat-gateway";


const item = "group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-sky-500 disabled:opacity-50";
const field = "h-7 w-full rounded border border-zinc-700 bg-zinc-900 px-2 outline-sky-500";

function WorktreeFields({ id, draft, getDraft }: { id: string; draft?: string; getDraft?: () => string }) {
  const [request] = useState(() => {
    const currentDraft = getDraft ? getDraft() : (draft ?? "");
    const settings = useSettings.getState().agents;
    return settings.suggestWorktreeNames && currentDraft.trim()
      ? { model: settings.worktreeNameModel ?? "", draft: currentDraft } : null;
  });
  const [branch, setBranch] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<{ branch: string; folder: string } | null>(null);
  const [existing, setExisting] = useState(false);
  const [hint, setHint] = useState("");
  useEffect(() => {
    if (!request) return;
    if (!request.model) {
      setHint("Choose a model in AI Agent settings or enter names manually.");
      return;
    }
    const controller = new AbortController();
    setHint("Suggesting names...");
    void generateWorktreeNames(request.model, request.draft, controller.signal).then(names => {
      if (!names || controller.signal.aborted) return;
      setSuggestion(names);

      setHint("");
    }).catch(() => {
      if (!controller.signal.aborted) setHint("Could not suggest names. Enter them manually or check AI Chat and model settings.");
    });
    return () => controller.abort();
  }, [request]);

  return <>
    <input id={id + "-branch"} autoFocus className={field} required name="branch" aria-label="Branch" placeholder="Branch name"
      value={branch ?? (existing ? "" : suggestion?.branch ?? "")} onChange={event => setBranch(event.target.value)} />
    <label id={id + "-existing-label"} className="flex items-center gap-2">
      <input id={id + "-existing"} type="checkbox" name="existing" checked={existing}
        onChange={event => setExisting(event.target.checked)} />Use existing local branch
    </label>
    <input id={id + "-folder"} className={field} required name="folder" aria-label="Host worktree folder name" placeholder="Folder name on this computer"
      value={folder ?? (existing ? "" : suggestion?.folder ?? "")} onChange={event => setFolder(event.target.value)} />
    <p id={id + "-storage"} className="text-zinc-300">Stored in local app data on this computer, outside the project.</p>
    {!existing && hint && <p id={id + "-hint"} role="status" className="text-zinc-300">{hint}</p>}
  </>;
}

export const ChatWorktree = memo(function ChatWorktree({ draft, getDraft, id, project, agent, session, recordId: pinned, running }: {
  draft?: string; getDraft?: () => string; id: string; project: string; agent: string; session: string; recordId: string | null; running: boolean;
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
  const eligible = useWorktreeProject(project);
  const [rows, setRows] = useState<WorktreeCheckout[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const key = sessionKey(agent, session);
  const intent = useAgents(s => s.project === project ? s.states[key]?.worktreeIntent : undefined);
  const queued = useAgents(s => s.project === project && s.states[key]?.queue.some(turn => turn.worktree));
  const locked = running || !!queued;
  const label = intent?.stage ?? (intent ? (intent.path ? "Reconnect on send" : "AI worktree on send")
    : selected ? fileName(selected) : "Project directory");
  function toggleAI() {
    const store = useAgents.getState();
    if (locked || busy || store.project !== project) return;
    store.selectAIWorktree(key, intent ? undefined : { recordId: recordId ?? null });
    panel.current?.hidePopover();
    trigger.current?.closest("[data-agent-composer]")?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
  }
  const hint = `Git worktree · ${label}\n${selected || project}` +
    (intent ? "\n" + (intent.path) : "") +
    (running ? "\nSwitch worktrees after this turn" : "");

  async function load() {
    setBusy("Loading worktrees…");
    setError("");
    setRows([]);
    try {
      setRows(await listWorktrees(project, "."));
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
        path = await createWorktree(project, ".", folder, String(data.get("branch")).trim(), data.has("existing") ? null : "HEAD");
        created = true;
        setCreating(false);
      }
      await setSessionWorktree(project, agent, session, id, path);
      if (useAgents.getState().project === project) useAgents.getState().selectAIWorktree(key);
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

  if (!eligible) {
    const reason = "Worktrees need a Git repository. Open the main repository folder as your project.";
    return <div id={id} title={reason} tabIndex={0} aria-label={reason}
      className="ml-auto min-w-0 max-w-[45%] cursor-not-allowed rounded focus-visible:outline-sky-500">
      <button id={id + "-toggle"} type="button" disabled aria-label={"Git worktree. " + reason}
        className="pointer-events-none flex h-6 max-w-full items-center gap-1 px-1 text-xs text-zinc-400">
        <Folder size={14} className="shrink-0"/>
        <span id={id + "-name"} className="truncate">{label}</span>
        <ChevronDown size={12} className="shrink-0"/>
      </button>
    </div>;
  }
  const matches = rows.filter(row => !row.main && !sameProject(row.path, project) &&
    (row.branch + " " + row.path).toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div id={id} className="ml-auto min-w-0 max-w-[45%]">
      <button id={id + "-toggle"} ref={trigger} type="button" popoverTarget={id + "-panel"}
        title={hint} aria-label={hint} aria-haspopup="dialog" aria-expanded={open} disabled={locked || !!busy && !open}
        className="flex h-6 max-w-full items-center gap-1 rounded px-1 text-zinc-200 hover:bg-zinc-800 focus-visible:outline-sky-500 disabled:opacity-50"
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
        {intent ? <Sparkles id={id + "-ai-icon"} size={14} className="shrink-0 text-sky-400" />
          : selected ? <TreePine id={id + "-icon"} size={14} className="shrink-0 text-sky-400" />
          : <Folder id={id + "-icon"} size={14} className="shrink-0" />}
        <span id={id + "-name"} aria-live="polite" className="truncate text-xs">{label}</span>
        <ChevronDown id={id + "-arrow"} size={12} className="shrink-0" />
      </button>
      <div id={id + "-panel"} ref={panel} popover="auto" role="dialog" aria-label="Git worktree"
        className="fixed inset-auto m-0 w-[340px] max-w-[96vw] overflow-auto rounded-lg border border-zinc-700 bg-zinc-900 text-xs text-zinc-200 shadow-xl"
        onToggle={event => {
          setOpen(event.newState === "open");
          if (event.newState === "closed") setCreating(false);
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
        {creating ? (
          <form id={id + "-form"} className="grid gap-2 p-3" onSubmit={e => {
            e.preventDefault();
            void select(null, new FormData(e.currentTarget));
          }}>
            <strong className="font-medium">Create worktree</strong>
            <WorktreeFields id={id} draft={draft} getDraft={getDraft} />
            <div className="flex justify-end gap-2">
              <button type="button" disabled={!!busy} onClick={() => setCreating(false)}>Cancel</button>
              <button type="submit" disabled={locked || !!busy} className="rounded bg-sky-700 px-2 py-1 text-white disabled:opacity-50">Create and use</button>
            </div>
          </form>
        ) : <>
          <div className="flex items-center gap-2 border-b border-zinc-800 px-3 text-zinc-300">
            <Search size={14} />
            <input id={id + "-filter"} role="combobox" aria-expanded={open} aria-controls={id + "-list"} aria-label="Find a worktree"
              className="h-9 min-w-0 flex-1 bg-transparent text-zinc-200 outline-none" placeholder="Find a worktree" value={query}
              onChange={e => setQuery(e.target.value)} onKeyDown={e => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) panel.current?.querySelector<HTMLButtonElement>("[data-checkout]:enabled")?.click();
              }} />
          </div>
          <div id={id + "-list"} role="listbox" aria-label="Working directory" className="max-h-[36vh] overflow-y-auto p-1">
            <button id={id + "-root"} type="button" role="option" aria-selected={!selected && !intent} className={item} disabled={locked || !!busy}
              title={project} onClick={() => void select(null)}>
              <Folder size={14} className="shrink-0" />
              <span id={id + "-root-info"} className="min-w-0 flex-1">
                <span id={id + "-root-name"} className="block truncate">Project directory</span>
                <span id={id + "-root-path"} className="block truncate text-zinc-300 group-hover:text-zinc-200 group-focus-visible:text-zinc-200">{project}</span>
              </span>
              {!intent && !selected && <Check size={14} />}
            </button>
            {matches.map((row, i) => {
              const active = !intent && !!selected && sameProject(row.path, selected);
              const reason = row.external ? "Unmanaged worktree" : row.missing || row.prunable !== null ? "Unavailable" : "";
              return <button id={id + "-option-" + i} key={row.path} type="button" data-checkout role="option" aria-selected={active}
                title={`${row.branch || row.head}\n${row.path}`} disabled={locked || !!busy || !!reason} className={item} onClick={() => void select(row.path)}>
                <TreePine size={14} className="shrink-0" />
                <span id={id + "-info-" + i} className="min-w-0 flex-1">
                  <span id={id + "-name-" + i} className="block truncate">{fileName(row.path)}</span>
                  <span id={id + "-details-" + i} className="block truncate text-zinc-300 group-hover:text-zinc-200 group-focus-visible:text-zinc-200">
                    {row.branch || row.head.slice(0, 8)} · {relativeTo(project, row.path) || row.path}
                  </span>
                </span>
                {reason || (active && <Check size={14} />)}
              </button>;
            })}
            {!matches.length && !busy && !error && <p className="p-2 text-zinc-300">No matching linked worktrees</p>}
          </div>
          <div id={id + "-actions"} className="border-t border-zinc-800 p-1">
            <button id={id + "-create"} type="button" disabled={locked || !!busy} className={item}
              onClick={() => setCreating(true)}><Plus size={14} />Create worktree</button>
            <button id={id + "-create-ai"} type="button" disabled={locked || !!busy} className={item}
              aria-pressed={!!intent} aria-describedby={id + "-ai-help"} title={"Choose a worktree naming model in AI Agent settings."} onClick={toggleAI}>
              <Sparkles size={14} className="shrink-0" />
              {intent ? "Cancel AI worktree" : "Create Worktree (AI Generated Name)"}
            </button>
            <p id={id + "-ai-help"} className="px-2 pb-1 pl-7 text-[11px] leading-4 text-zinc-300">
              {intent?.path && "Send again to reconnect to " + fileName(intent.path)}
            </p>
          </div>
        </>}
        {busy && <p role="status" className="px-3 py-2 text-zinc-300">{busy}</p>}
        {error && <p role="alert" className="break-words px-3 py-2 text-red-400">{error}{" "}
          {!creating && <button type="button" className="underline" onClick={() => void load()}>Refresh</button>}</p>}
      </div>
    </div>
  );
});
