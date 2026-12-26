import { GitBranch } from "lucide-react";
import { useState } from "react";
import type { RepoStatus } from "../../../../../types/git";
import { AgentBrandIcon, hasAgentBrand } from "../../Agent/AgentBrandIcon";
import { cn } from "../../../lib/cn";
import {
  cardStatusLabel,
  dashboardGroups,
  gitChangeTotal,
  providerSummary,
  statusBreakdown,
  type ProjectsTabCard,
} from "./projects-board";
import { ProjectsTabActions } from "./ProjectsTabActions";
import { ProjectsTabStatusIcon } from "./ProjectsTabStatusIcon";

export type ProjectsDashboardProject = {
  id: string;
  name: string;
  path: string;
  git: RepoStatus | undefined;
  running: number;
  waiting: number;
  chats: number;
};

type Props = {
  id: string;
  loading: boolean;
  error: string | null;
  cards: ProjectsTabCard[];
  projects: ProjectsDashboardProject[];
  onOpenChat: (card: ProjectsTabCard) => void;
  onOpenProject: (projectId: string) => void;
  onAllow: (card: ProjectsTabCard) => Promise<void> | void;
  onDeny: (card: ProjectsTabCard) => Promise<void> | void;
  onStop: (card: ProjectsTabCard) => Promise<void> | void;
};

const METRICS = [
  { key: "waiting", label: "Waiting", text: "text-amber-300", bar: "bg-amber-400" },
  { key: "running", label: "Running", text: "text-sky-300", bar: "bg-sky-400" },
  { key: "failure", label: "Failed", text: "text-red-400", bar: "bg-red-400" },
  { key: "idle", label: "Idle", text: "text-zinc-200", bar: "bg-zinc-500" },
] as const;

function gitLabel(git: RepoStatus | undefined) {
  if (!git) return "Git status unavailable";
  if (git.error) return git.error;
  const parts = [git.branch || (git.detached ? "Detached" : "No branch")];
  if (git.dirty) {
    const changes = [
      git.staged ? `${git.staged} staged` : "",
      git.unstaged ? `${git.unstaged} unstaged` : "",
      git.untracked ? `${git.untracked} untracked` : "",
    ].filter(Boolean);
    parts.push(changes.join(", ") || "Uncommitted changes");
  } else {
    parts.push("Clean");
  }
  if (git.ahead) parts.push(`${git.ahead} ahead`);
  if (git.behind) parts.push(`${git.behind} behind`);
  return parts.join(" · ");
}

function percent(value: number, total: number) {
  if (total <= 0 || value <= 0) return 0;
  return Math.max(6, Math.round((value / total) * 100));
}

export function ProjectsDashboardPanelView({
  id, loading, error, cards, projects, onOpenChat, onOpenProject, onAllow, onDeny, onStop,
}: Props) {
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const breakdown = statusBreakdown(cards);
  const groups = dashboardGroups(cards);
  const providers = providerSummary(cards);
  const providerMax = Math.max(1, ...providers.map((row) => row.chats));
  const changeMax = Math.max(1, ...projects.map((project) => gitChangeTotal(project.git)));
  const dirty = projects.filter((project) => project.git?.dirty).length;

  const run = async (card: ProjectsTabCard, action: (card: ProjectsTabCard) => Promise<void> | void) => {
    if (busy[card.key]) return;
    setBusy((current) => ({ ...current, [card.key]: true }));
    try {
      await action(card);
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[card.key];
        return next;
      });
    }
  };

  if (loading && cards.length === 0 && projects.length === 0) {
    return <p id={`${id}-loading`} className="px-4 py-3 text-xs text-zinc-500">Loading project state...</p>;
  }

  return (
    <div id={id} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-[13px] text-zinc-300">
      {error ? <p id={`${id}-error`} className="px-4 py-2 text-xs text-red-400">{error}</p> : null}

      <div id={`${id}-insights`} className="shrink-0 border-b border-zinc-800 px-4 py-3">
        <div id={`${id}-metrics`} className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-5">
          {METRICS.map((item) => (
            <div id={`${id}-metric-${item.key}`} key={item.key} className="min-w-0">
              <div id={`${id}-metric-${item.key}-row`} className="flex items-baseline gap-2">
                <span id={`${id}-metric-${item.key}-value`} className={cn("text-base font-medium tabular-nums leading-none", item.text)}>
                  {breakdown[item.key]}
                </span>
                <span id={`${id}-metric-${item.key}-label`} className="truncate text-[11px] text-zinc-500">{item.label}</span>
              </div>
              <div
                id={`${id}-metric-${item.key}-meter`}
                role="meter"
                aria-label={`${item.label} chats`}
                aria-valuemin={0}
                aria-valuemax={Math.max(breakdown.total, 1)}
                aria-valuenow={breakdown[item.key]}
                className="mt-2 h-1 overflow-hidden rounded-full bg-zinc-800"
              >
                <div
                  id={`${id}-metric-${item.key}-bar`}
                  className={cn("h-full rounded-full", item.bar)}
                  style={{ width: `${percent(breakdown[item.key], breakdown.total)}%` }}
                />
              </div>
            </div>
          ))}
          <div id={`${id}-metric-dirty`} className="min-w-0">
            <div id={`${id}-metric-dirty-row`} className="flex items-baseline gap-2">
              <span id={`${id}-metric-dirty-value`} className={cn("text-base font-medium tabular-nums leading-none", dirty ? "text-red-400" : "text-zinc-200")}>
                {dirty}
              </span>
              <span id={`${id}-metric-dirty-label`} className="truncate text-[11px] text-zinc-500">Edited</span>
            </div>
            <div
              id={`${id}-metric-dirty-meter`}
              role="meter"
              aria-label="Edited projects"
              aria-valuemin={0}
              aria-valuemax={Math.max(projects.length, 1)}
              aria-valuenow={dirty}
              className="mt-2 h-1 overflow-hidden rounded-full bg-zinc-800"
            >
              <div
                id={`${id}-metric-dirty-bar`}
                className={cn("h-full rounded-full", dirty ? "bg-red-400" : "bg-zinc-600")}
                style={{ width: `${percent(dirty, projects.length)}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      <div id={`${id}-body`} className="grid min-h-0 min-w-0 flex-1 grid-cols-1 overflow-auto xl:grid-cols-[minmax(0,1fr)_16.5rem] xl:overflow-hidden">
        <section id={`${id}-inbox`} className="min-w-0 xl:overflow-auto">
          {cards.length === 0 ? (
            <p id={`${id}-inbox-empty`} className="px-4 py-8 text-xs text-zinc-500">
              No chats in these projects yet. Open Tree to start one.
            </p>
          ) : groups.map((group) => group.cards.length === 0 ? null : (
            <section id={`${id}-group-${group.id}`} key={group.id}>
              <header id={`${id}-group-${group.id}-header`} className="sticky top-0 z-10 flex h-8 items-center gap-2 bg-zinc-950/95 px-4">
                <h2 id={`${id}-group-${group.id}-title`} className="text-[11px] font-medium text-zinc-400">{group.label}</h2>
                <span id={`${id}-group-${group.id}-count`} className="tabular-nums text-[11px] text-zinc-600">{group.cards.length}</span>
              </header>
              <div id={`${id}-group-${group.id}-list`}>
                {group.cards.map((card) => (
                  <div
                    id={`${id}-inbox-${card.key}`}
                    key={card.key}
                    className="group flex h-8 items-center gap-2 px-4 hover:bg-zinc-900/80"
                  >
                    <button
                      id={`${id}-inbox-${card.key}-open`}
                      type="button"
                      onClick={() => onOpenChat(card)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-1 focus-visible:outline-sky-500"
                    >
                      <ProjectsTabStatusIcon id={`${id}-inbox-${card.key}-status-icon`} card={card} />
                      <span id={`${id}-inbox-${card.key}-title`} className="min-w-0 flex-1 truncate text-zinc-100">{card.title}</span>
                      <span id={`${id}-inbox-${card.key}-meta`} className="hidden min-w-0 max-w-[48%] items-center gap-2 truncate text-[11px] text-zinc-500 md:flex">
                        <span id={`${id}-inbox-${card.key}-project`} className="truncate">{card.projectName}</span>
                        {hasAgentBrand(card.agent) ? (
                          <AgentBrandIcon id={`${id}-inbox-${card.key}-icon`} agent={card.agent} className="size-3" />
                        ) : (
                          <span id={`${id}-inbox-${card.key}-icon`} className="size-3 shrink-0 rounded-sm bg-zinc-700" />
                        )}
                        <span id={`${id}-inbox-${card.key}-provider`} className="truncate">{card.agentLabel}</span>
                        {card.model ? <span id={`${id}-inbox-${card.key}-model`} className="hidden truncate lg:inline">{card.model}</span> : null}
                      </span>
                      <span
                        id={`${id}-inbox-${card.key}-status`}
                        className={cn(
                          "hidden w-28 shrink-0 truncate text-right text-[11px] lg:inline",
                          card.approval || card.question || card.plan || card.kind === "attention" ? "text-amber-300"
                            : card.kind === "running" ? "text-sky-300"
                              : card.kind === "failure" ? "text-red-400" : "text-zinc-500",
                        )}
                      >
                        {card.permissionTitle || cardStatusLabel(card)}
                      </span>
                    </button>
                    <ProjectsTabActions
                      id={`${id}-inbox-${card.key}-actions`}
                      card={card}
                      busy={Boolean(busy[card.key])}
                      onOpen={() => onOpenChat(card)}
                      onAllow={() => { void run(card, onAllow); }}
                      onDeny={() => { void run(card, onDeny); }}
                      onStop={() => { void run(card, onStop); }}
                    />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </section>

        <aside id={`${id}-side`} className="min-w-0 border-t border-zinc-800 xl:overflow-auto xl:border-l xl:border-t-0">
          <section id={`${id}-providers`} className="border-b border-zinc-800 px-3 py-3">
            <h2 id={`${id}-providers-title`} className="mb-2 px-1 text-[11px] font-medium text-zinc-400">Providers</h2>
            {providers.length === 0 ? (
              <p id={`${id}-providers-empty`} className="px-1 text-xs text-zinc-600">No agent chats are using a provider yet.</p>
            ) : (
              <div id={`${id}-providers-list`} className="flex flex-col gap-2">
                {providers.map((row) => (
                  <div id={`${id}-provider-${row.agent}`} key={row.agent} className="rounded px-1 py-1 hover:bg-zinc-900/70">
                    <div id={`${id}-provider-${row.agent}-head`} className="mb-1 flex items-center gap-2">
                      {hasAgentBrand(row.agent) ? (
                        <AgentBrandIcon id={`${id}-provider-${row.agent}-icon`} agent={row.agent} className="size-3.5" />
                      ) : (
                        <span id={`${id}-provider-${row.agent}-icon`} className="size-3.5 shrink-0 rounded-sm bg-zinc-700" />
                      )}
                      <span id={`${id}-provider-${row.agent}-name`} className="min-w-0 flex-1 truncate text-zinc-200">{row.label}</span>
                      <span id={`${id}-provider-${row.agent}-count`} className="tabular-nums text-[11px] text-zinc-500">{row.chats}</span>
                    </div>
                    <div
                      id={`${id}-provider-${row.agent}-meter`}
                      role="meter"
                      aria-label={`${row.label} chats`}
                      aria-valuemin={0}
                      aria-valuemax={providerMax}
                      aria-valuenow={row.chats}
                      className="h-1 overflow-hidden rounded-full bg-zinc-800"
                    >
                      <div
                        id={`${id}-provider-${row.agent}-bar`}
                        className="h-full rounded-full bg-zinc-400"
                        style={{ width: `${percent(row.chats, providerMax)}%` }}
                      />
                    </div>
                    <p id={`${id}-provider-${row.agent}-models`} className="mt-1 truncate text-[11px] text-zinc-500">
                      {row.models.length ? row.models.join(", ") : "Default model"}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section id={`${id}-projects`} className="px-3 py-3">
            <h2 id={`${id}-projects-title`} className="mb-2 px-1 text-[11px] font-medium text-zinc-400">Projects</h2>
            {projects.length === 0 ? (
              <p id={`${id}-projects-empty`} className="px-1 text-xs text-zinc-600">Add a project to see its state here.</p>
            ) : (
              <div id={`${id}-projects-list`} className="flex flex-col">
                {projects.map((project) => {
                  const changes = gitChangeTotal(project.git);
                  return (
                    <button
                      id={`${id}-project-${project.id}`}
                      key={project.id}
                      type="button"
                      onClick={() => onOpenProject(project.id)}
                      className="rounded px-1 py-1.5 text-left hover:bg-zinc-900 focus-visible:outline-1 focus-visible:outline-sky-500"
                    >
                      <span id={`${id}-project-${project.id}-head`} className="mb-1 flex items-center gap-2">
                        <GitBranch
                          id={`${id}-project-${project.id}-icon`}
                          size={13}
                          className={cn("shrink-0", project.git?.dirty ? "text-red-400" : "text-zinc-500")}
                        />
                        <span id={`${id}-project-${project.id}-name`} className="min-w-0 flex-1 truncate text-zinc-100">{project.name}</span>
                        <span id={`${id}-project-${project.id}-chats`} className="tabular-nums text-[11px] text-zinc-500">{project.chats}</span>
                      </span>
                      <span
                        id={`${id}-project-${project.id}-meter`}
                        role="meter"
                        aria-label={`${project.name} file changes`}
                        aria-valuemin={0}
                        aria-valuemax={changeMax}
                        aria-valuenow={changes}
                        className="block h-1 overflow-hidden rounded-full bg-zinc-800"
                      >
                        <span
                          id={`${id}-project-${project.id}-bar`}
                          className={cn("block h-full rounded-full", changes ? "bg-red-400" : "bg-zinc-700")}
                          style={{ width: `${changes ? percent(changes, changeMax) : 0}%` }}
                        />
                      </span>
                      <span id={`${id}-project-${project.id}-git`} className="mt-1 block truncate text-[11px] text-zinc-500" title={project.path}>
                        {gitLabel(project.git)}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
      </div>
      {loading ? <p id={`${id}-refreshing`} className="px-4 py-2 text-[11px] text-zinc-600">Refreshing chats...</p> : null}
    </div>
  );
}
