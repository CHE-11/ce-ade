import { ArrowUpRight, FolderGit2, FolderPlus, GitBranch, MessageSquarePlus } from "lucide-react";
import type { RepoStatus } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { Button } from "../Button";
import { overviewSections, providerSummary } from "./dashboard-cards";
import { clearFilters, type DashboardFilter, type FilteredDashboard } from "./dashboard-filter";
import { useDashboardState } from "./dashboard-state";
import { providerColor } from "./DashboardCharts";
import { DashboardBulkBar } from "./DashboardBulkBar";
import { DashboardChats } from "./DashboardChats";
import { WeekActivity } from "./DashboardInsights";
import { DashboardKpiStrip } from "./DashboardKpiStrip";
import { IconButton, ProviderIcon, Section, TextButton } from "./DashboardParts";
import { DashboardQuestions, type useDashboardQuestions } from "./DashboardQuestions";
import { DashboardQuotaWidget } from "./DashboardQuotaWidget";
import { ReviewQueue } from "./ReviewQueue";
import type { Dashboard } from "./useDashboard";

type Props = {
  id: string;
  data: Dashboard;
  visible: FilteredDashboard;
  questions: ReturnType<typeof useDashboardQuestions>;
  projectId: string | null;
  provider?: string | null;
  filter?: DashboardFilter;
  filtered: boolean;
  compact?: boolean;
  activeRuns?: number;
  showOverviewLimits?: boolean;
  onAddProject: () => void;
  onShowAll: () => void;
  onQuickChatForProject?: (projectId: string) => void;
};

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

function Projects({
  id,
  data,
  projectId,
  compact,
  onAddProject,
  onQuickChatForProject,
}: Pick<Props, "id" | "data" | "projectId" | "compact" | "onAddProject" | "onQuickChatForProject">) {
  return (
    <Section
      id={id}
      title="Projects"
      count={data.projects.length}
      action={<IconButton id={id + "-add"} icon={FolderPlus} label="Add project" onClick={onAddProject} />}
    >
      {data.projects.map(({ id: key, path, name, git, chats, waiting, running }) => {
        const sid = id + "-" + key;
        const active = projectId === key;
        const Icon = git && !git.error ? GitBranch : FolderGit2;
        const status = gitLabel(git);
        return (
          <div
            id={sid}
            key={key}
            className={cn(
              "group/project flex min-w-0 items-center rounded-md pr-1 hover:bg-zinc-900 focus-within:bg-zinc-900",
              active && "bg-sky-500/10",
            )}
          >
            <button
              id={sid + "-filter"}
              type="button"
              aria-pressed={active}
              title={`${active ? "Show all projects" : "Filter by " + name}\n${path}\n${status}`}
              onClick={() => useDashboardState.setState({ ...clearFilters, projectId: active ? null : key })}
              className={cn(
                "min-w-0 flex-1 rounded px-1.5 text-left focus-visible:outline-1 focus-visible:outline-sky-500",
                compact ? "py-1.5" : "py-2",
              )}
            >
              <span id={sid + "-head"} className="flex items-center gap-2">
                <Icon id={sid + "-icon"} size={14} className={cn("shrink-0 text-zinc-400", git?.dirty && "text-amber-300", active && "text-sky-300")} />
                <span id={sid + "-name"} className="min-w-0 flex-1 truncate text-[12px] text-zinc-200">{name}</span>
                <span id={sid + "-count"} className={cn("shrink-0 text-[11px] text-zinc-400 tabular-nums", waiting ? "text-amber-300" : running && "text-sky-300")}>
                  {waiting ? waiting + " waiting" : running ? running + " running" : chats + (chats === 1 ? " chat" : " chats")}
                </span>
              </span>
              <span id={sid + "-git"} className="mt-0.5 block truncate pl-[22px] text-[11px] text-zinc-400">{status}</span>
            </button>
            {onQuickChatForProject ? (
              <IconButton
                id={sid + "-new-chat"}
                icon={MessageSquarePlus}
                label={`New chat in ${name}`}
                className="opacity-0 group-hover/project:opacity-100 group-focus-within/project:opacity-100"
                onClick={() => onQuickChatForProject(key)}
              />
            ) : null}
            <IconButton id={sid + "-open"} icon={ArrowUpRight} label={`Open project · ${name}\n${path}`} onClick={() => void data.openProject(key)} />
          </div>
        );
      })}
    </Section>
  );
}

function Providers({ id, visible, provider }: Pick<Props, "id" | "visible" | "provider">) {
  const providers = providerSummary(visible.cards);
  if (!providers.length) return null;
  const activeKey = provider?.trim().toLowerCase() || null;
  return (
    <Section id={id} title="Providers">
      <div id={id + "-bar"} aria-hidden className="mb-3 flex h-1.5 gap-0.5 overflow-hidden rounded-sm">
        {providers.map(({ agent, chats }) => (
          <span id={id + "-segment-" + agent} key={agent} style={{ flexGrow: chats, background: providerColor(agent) }} />
        ))}
      </div>
      {providers.map(({ agent, label, chats, models }) => {
        const key = agent.trim().toLowerCase();
        const selected = activeKey === key;
        return (
          <button
            id={id + "-" + agent}
            key={agent}
            type="button"
            aria-pressed={selected}
            title={selected ? "Show all providers" : `Filter by ${label}`}
            onClick={() => useDashboardState.setState({ provider: selected ? null : key })}
            className={cn(
              "flex w-full items-center gap-2 rounded px-1.5 py-1.5 text-left text-[11px] hover:bg-zinc-900 focus-visible:outline-1 focus-visible:outline-sky-500",
              selected && "bg-sky-500/10",
            )}
          >
            <span id={id + "-mark-" + agent} aria-hidden className="h-3 w-0.5 shrink-0 rounded-full" style={{ background: providerColor(agent) }} />
            <ProviderIcon id={id + "-icon-" + agent} agent={agent} />
            <span id={id + "-name-" + agent} className="max-w-[45%] truncate text-zinc-200" title={label}>{label}</span>
            <span id={id + "-model-" + agent} title={models.join(", ")} className="min-w-0 flex-1 truncate text-zinc-400">{models.join(", ")}</span>
            <span id={id + "-count-" + agent} className="text-zinc-400 tabular-nums">{chats}</span>
          </button>
        );
      })}
    </Section>
  );
}

export function DashboardOverview({
  id,
  data,
  visible,
  questions,
  filtered,
  projectId,
  provider = null,
  filter = "all",
  compact = false,
  activeRuns = 0,
  showOverviewLimits = false,
  onAddProject,
  onShowAll,
  onQuickChatForProject,
}: Props) {
  const { ready, running, recent } = overviewSections(visible.cards);
  return (
    <div id={id} className={cn("min-w-0", compact ? "space-y-4" : "space-y-5")}>
      <DashboardKpiStrip
        id={id + "-kpis"}
        data={data}
        projectId={projectId}
        filter={filter}
        activeRuns={activeRuns}
        compact={compact}
      />
      <div id={id + "-grid"} className="grid min-w-0 grid-cols-1 gap-6 @4xl:grid-cols-[minmax(0,1fr)_minmax(16rem,27%)] @5xl:gap-8">
        <div id={id + "-main"} className={cn("@container min-w-0", compact ? "space-y-4" : "space-y-5")}>
          <DashboardBulkBar id={id + "-bulk"} cards={visible.cards} />
          <ReviewQueue
            id="dashboard-reviews"
            items={data.reviews}
            matches={visible.matches}
            onShowAll={onShowAll}
            onOpenChat={(chat) => { if (chat.agent && chat.session) data.openChatAt(chat.projectId, chat.agent, chat.session); }}
          />
          <DashboardQuestions rows={questions} />
          <DashboardChats id={id + "-ready"} title="Ready to review" data={data} cards={ready} compact={compact} />
          <DashboardChats id={id + "-running"} title="Running" data={data} cards={running} compact={compact} />
          <DashboardChats id={id + "-recent"} title="Recent chats" data={data} cards={recent} limit={filtered ? undefined : 10} compact={compact} />
          {!data.loading && !data.error && !questions.length && !visible.cards.length && !visible.reviews.length ? (
            <div id={id + "-empty"} className="flex flex-wrap items-center gap-2 text-[13px] text-zinc-400">
              {filtered ? (
                <>No matching chats. <TextButton id={id + "-clear"} className="text-sky-300" onClick={onShowAll}>Clear filters</TextButton></>
              ) : data.projects.length ? "Start a chat with Quick Launch or in Agent to see its progress and replies here." : (
                <Button id={id + "-add"} size="sm" onClick={onAddProject}><FolderPlus id={id + "-add-icon"} size={14} />Add your first project</Button>
              )}
            </div>
          ) : null}
        </div>
        <aside id={id + "-side"} aria-label="Workspace activity" className="min-w-0 space-y-5 border-t border-zinc-800 pt-4 @4xl:border-t-0 @4xl:border-l @4xl:pt-0 @4xl:pl-5">
          <WeekActivity id={id + "-week"} data={data} projectId={projectId} />
          <DashboardQuotaWidget id={id + "-quotas"} expanded={showOverviewLimits} />
          {data.projects.length ? (
            <Projects
              id={id + "-projects"}
              data={data}
              projectId={projectId}
              compact={compact}
              onAddProject={onAddProject}
              onQuickChatForProject={onQuickChatForProject}
            />
          ) : null}
          <Providers id={id + "-providers"} visible={visible} provider={provider} />
        </aside>
      </div>
    </div>
  );
}
