import { ArrowUpRight, FolderGit2, FolderPlus, GitBranch } from "lucide-react";
import type { RepoStatus } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { Button } from "../Button";
import { overviewSections, providerSummary } from "./dashboard-cards";
import { clearFilters, type FilteredDashboard } from "./dashboard-filter";
import { useDashboardState } from "./dashboard-state";
import { providerColor } from "./DashboardCharts";
import { DashboardChats } from "./DashboardChats";
import { DashboardQuestions, type useDashboardQuestions } from "./DashboardQuestions";
import { WeekActivity } from "./DashboardInsights";
import { IconButton, ProviderIcon, Section, TextButton } from "./DashboardParts";
import { ReviewQueue } from "./ReviewQueue";
import type { Dashboard } from "./useDashboard";

type Props = {
  id: string;
  data: Dashboard;
  visible: FilteredDashboard;
  questions: ReturnType<typeof useDashboardQuestions>;
  projectId: string | null;
  filtered: boolean;
  onAddProject: () => void;
  onShowAll: () => void;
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

function Projects({ id, data, projectId, onAddProject }: Pick<Props, "id" | "data" | "projectId" | "onAddProject">) {
  return (
    <Section id={id} title="Projects" count={data.projects.length}
      action={<IconButton id={id + "-add"} icon={FolderPlus} label="Add project" onClick={onAddProject} />}>
      {data.projects.map(({ id: key, path, name, git, chats, waiting, running }) => {
        const sid = id + "-" + key;
        const active = projectId === key;
        const Icon = git && !git.error ? GitBranch : FolderGit2;
        const status = gitLabel(git);
        return (
          <div id={sid} key={key} className={cn("group/project flex min-w-0 items-center rounded-md pr-1 hover:bg-zinc-900 focus-within:bg-zinc-900", active && "bg-sky-500/10")}>
            <button id={sid + "-filter"} type="button" aria-pressed={active}
              title={`${active ? "Show all projects" : "Filter by " + name}\n${path}\n${status}`}
              onClick={() => useDashboardState.setState({ ...clearFilters, projectId: active ? null : key })}
              className="min-w-0 flex-1 rounded px-1.5 py-2 text-left focus-visible:outline-1 focus-visible:outline-sky-500">
              <span id={sid + "-head"} className="flex items-center gap-2">
                <Icon id={sid + "-icon"} size={14} className={cn("shrink-0 text-zinc-400", git?.dirty && "text-amber-300", active && "text-sky-300")} />
                <span id={sid + "-name"} className="min-w-0 flex-1 truncate text-[12px] text-zinc-200">{name}</span>
                <span id={sid + "-count"} className={cn("shrink-0 text-[11px] text-zinc-400 tabular-nums", waiting ? "text-amber-300" : running && "text-sky-300")}>
                  {waiting ? waiting + " waiting" : running ? running + " running" : chats + (chats === 1 ? " chat" : " chats")}
                </span>
              </span>
              <span id={sid + "-git"} className="mt-0.5 block truncate pl-[22px] text-[11px] text-zinc-400">{status}</span>
            </button>
            <IconButton id={sid + "-open"} icon={ArrowUpRight} label={`Open project · ${name}\n${path}`} onClick={() => void data.openProject(key)} />
          </div>
        );
      })}
    </Section>
  );
}

function Providers({ id, visible }: Pick<Props, "id" | "visible">) {
  const providers = providerSummary(visible.cards);
  if (!providers.length) return null;
  return (
    <Section id={id} title="Providers">
      <div id={id + "-bar"} aria-hidden className="mb-3 flex h-1.5 gap-0.5 overflow-hidden rounded-sm">
        {providers.map(({ agent, chats }) => <span id={id + "-segment-" + agent} key={agent} style={{ flexGrow: chats, background: providerColor(agent) }} />)}
      </div>
      {providers.map(({ agent, label, chats, models }) => (
        <div id={id + "-" + agent} key={agent} className="flex items-center gap-2 py-1.5 text-[11px]">
          <span id={id + "-mark-" + agent} aria-hidden className="h-3 w-0.5 shrink-0 rounded-full" style={{ background: providerColor(agent) }} />
          <ProviderIcon id={id + "-icon-" + agent} agent={agent} />
          <span id={id + "-name-" + agent} className="max-w-[45%] truncate text-zinc-200" title={label}>{label}</span>
          <span id={id + "-model-" + agent} title={models.join(", ")} className="min-w-0 flex-1 truncate text-zinc-400">{models.join(", ")}</span>
          <span id={id + "-count-" + agent} className="text-zinc-400 tabular-nums">{chats}</span>
        </div>
      ))}
    </Section>
  );
}

export function DashboardOverview({ id, data, visible, questions, filtered, projectId, onAddProject, onShowAll }: Props) {
  const { ready, running, recent } = overviewSections(visible.cards);
  return (
    <div id={id} className="grid min-w-0 grid-cols-1 gap-6 @4xl:grid-cols-[minmax(0,1fr)_minmax(16rem,27%)] @5xl:gap-8">
      <div id={id + "-main"} className="@container min-w-0 space-y-5">
        <ReviewQueue id="dashboard-reviews" items={data.reviews} matches={visible.matches} onShowAll={onShowAll}
          onOpenChat={(chat) => { if (chat.agent && chat.session) data.openChatAt(chat.projectId, chat.agent, chat.session); }} />
        <DashboardQuestions rows={questions} />
        <DashboardChats id={id + "-ready"} title="Ready to review" data={data} cards={ready} />
        <DashboardChats id={id + "-running"} title="Running" data={data} cards={running} />
        <DashboardChats id={id + "-recent"} title="Recent chats" data={data} cards={recent} limit={filtered ? undefined : 10} />
        {!data.loading && !data.error && !questions.length && !visible.cards.length && !visible.reviews.length ? (
          <div id={id + "-empty"} className="flex flex-wrap items-center gap-2 text-[13px] text-zinc-400">
            {filtered ? (
              <>No matching chats. <TextButton id={id + "-clear"} className="text-sky-300" onClick={onShowAll}>Clear filters</TextButton></>
            ) : data.projects.length ? "Start a chat in Agent to see its progress and replies here." : (
              <Button id={id + "-add"} size="sm" onClick={onAddProject}><FolderPlus id={id + "-add-icon"} size={14} />Add your first project</Button>
            )}
          </div>
        ) : null}
      </div>
      <aside id={id + "-side"} aria-label="Workspace activity" className="min-w-0 space-y-5 border-t border-zinc-800 pt-4 @4xl:border-t-0 @4xl:border-l @4xl:pt-0 @4xl:pl-5">
        <WeekActivity id={id + "-week"} data={data} projectId={projectId} />
        {data.projects.length ? <Projects id={id + "-projects"} data={data} projectId={projectId} onAddProject={onAddProject} /> : null}
        <Providers id={id + "-providers"} visible={visible} />
      </aside>
    </div>
  );
}
