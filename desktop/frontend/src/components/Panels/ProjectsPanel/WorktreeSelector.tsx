import { useEffect, useState } from "react";
import { GitBranch, Laptop, Monitor } from "lucide-react";
import type { ConnectDevice, Project, WorktreeCheckout } from "../../../../../types/git";
import { cn } from "@/lib/cn";
import { useComputers } from "@/lib/connect/computers";
import { discoverRepos, listWorktrees } from "@/lib/git-client";
import { fileName, projectKey, relativeTo } from "@/lib/paths";
import { useProjects } from "@/lib/stores/projects";
import { collectRepos } from "@/lib/tree";
import { Combobox } from "../../Combobox";
import { backgroundProjects } from "./host-projects";
import { LocalWorktreeReview } from "./LocalWorktreeReview";

export type LocalCheckout = { project: string; repo: string; row: WorktreeCheckout };
type Choice = {
  key: string; project: string; branch: string; computer: string; detail?: string; changed?: boolean;
  local?: LocalCheckout; remote?: { host: string; workspace: string };
};

// Only walk local projects when the picker opens. Publish each project's results
// as it finishes, without starting a separate filesystem scan for every project at once.
function useLocalChoices(projects: Project[], open: boolean) {
  const [local, setLocal] = useState<{ rows: Choice[]; messages: string[]; loading: boolean }>({ rows: [], messages: [], loading: false });
  useEffect(() => {
    if (!open) return;
    let live = true;
    async function scan() {
      const seen = new Set<string>();
      const rows: Choice[] = [], messages: string[] = [];
      setLocal({ rows: [], messages: [], loading: true });
      for (const project of projects) {
        if (!project.localPath) continue;
        try {
          const repos = collectRepos(await discoverRepos(project.path));
          for (const node of repos) {
            if (!live) return;
            const relative = relativeTo(project.path, node.path);
            if (relative === null) continue;
            const repo = relative || ".";
            const name = repo === "." ? project.name : `${project.name} / ${repo}`;
            try {
              const entries = await listWorktrees(project.path, repo);
              for (const row of entries) {
                const key = projectKey(row.path);
                if (row.missing || row.external || row.prunable != null || seen.has(key)) continue;
                seen.add(key);
                rows.push({ key, project: name, branch: row.branch || `Detached · ${row.head.slice(0, 8)}`,
                  computer: "This computer", detail: row.main ? "Project folder" : fileName(row.path),
                  local: { project: project.path, repo, row } });
              }
            } catch { messages.push(`${name} · Could not list worktrees. Reopen to retry.`); }
          }
        } catch { messages.push(`${project.name} · Project unavailable. Reopen to retry.`); }
        if (!live) return;
        setLocal({ rows: [...rows], messages: [...messages], loading: true });
      }
      if (live) setLocal({ rows, messages, loading: false });
    }
    void scan();
    return () => { live = false; };
  }, [projects, open]);
  return local;
}

export function WorktreeSelector({ host, all, computers }: { host: string; all: boolean; computers: ConnectDevice[] }) {
  const projects = useProjects(state => state.projects);
  const links = useComputers();
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<Choice>();
  const local = useLocalChoices(projects, !host && open);
  const agents = computers.filter(device => all || device.id === host);
  const rows = new Map<string, Choice>();
  const messages: string[] = [];
  if (!host) {
    for (const row of local.rows) rows.set(row.key, row);
    messages.push(...local.messages);
    if (local.loading) messages.push("Looking for local worktrees…");
  }
  for (const agent of agents) {
    const link = links[agent.id];
    if (!link?.worktrees) {
      messages.push(`${agent.name} · ${link?.worktreeError || (link?.session?.online ? "Loading worktrees…" : link?.status || "Connecting…")}`);
      continue;
    }
    for (const row of link.worktrees) {
      const key = `${agent.id}:${row.id}`;
      const detail = [!row.managed && "Project folder", row.dirty && "Uncommitted changes", row.ahead && "Not on main"].filter(Boolean).join(" · ");
      rows.set(key, { key, branch: row.branch, project: row.project, computer: agent.name, detail,
        changed: row.dirty || !!row.ahead, remote: { host: agent.id, workspace: row.id } });
    }
  }
  if (!rows.size && !messages.length) messages.push(host ? "No shared Git worktrees" : "No Git worktrees found");

  return <>
    <Combobox id="projects-worktree" value="" aria-label="Review worktree changes" title="Review worktree changes"
      searchable searchLabel="Find a worktree or project" placeholder="Worktrees"
      placeholderIcon={<GitBranch id="projects-worktree-icon" size={14} aria-hidden className="shrink-0 text-zinc-300"/>}
      className="h-8 shrink-0 gap-1 border-zinc-800 px-1.5 text-[12px] [&>span]:hidden @min-[320px]:px-2 @min-[320px]:[&>span]:inline @min-[320px]:[&>span]:text-zinc-200"
      onOpenChange={expanded => {
        setOpen(expanded);
        if (expanded) agents.forEach(device => links[device.id]?.refreshWorktrees());
      }}
      onValueChange={key => {
        const choice = rows.get(key);
        if (choice?.local) setReview(choice);
        if (choice?.remote) {
          const { host, workspace } = choice.remote;
          backgroundProjects(host, links[host]).review(workspace);
        }
      }}
      renderOption={(key, label, id) => {
        const row = rows.get(key);
        if (!row) return <span id={id + "-message"} className="max-w-72 wrap-anywhere text-zinc-400">{label}</span>;
        const Icon = all ? row.remote ? Monitor : Laptop : GitBranch;
        return <>
          <Icon id={id + "-icon"} size={15} aria-hidden className={cn("shrink-0", row.changed ? "text-red-400" : "text-zinc-400")}/>
          <span id={id + "-info"} className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere" title={row.local?.row.path ?? label}>
            <span id={id + "-branch"} className="font-medium">{row.branch}</span>
            <span id={id + "-project"} className="text-[11px] text-zinc-400">{[row.project, all && row.computer, row.detail].filter(Boolean).join(" · ")}</span>
          </span>
        </>;
      }}>
      {[...rows.values()].map((row, index) => <option id={`projects-worktree-${row.remote ? row.remote.host + "-" + row.remote.workspace : "local-" + index}`} key={row.key} value={row.key}>
        {[row.project, row.branch, row.computer, row.detail].filter(Boolean).join(" · ")}
      </option>)}
      {messages.map((message, index) => <option id={`projects-worktree-status-${index}`} key={index} value={`status-${index}`} disabled>{message}</option>)}
    </Combobox>
    {review?.local && <LocalWorktreeReview checkout={review.local} title={`${review.project} · ${review.branch}`} onClose={() => {
      setReview(undefined);
      document.getElementById("projects-worktree")?.focus({ preventScroll: true });
    }}/>}
  </>;
}
