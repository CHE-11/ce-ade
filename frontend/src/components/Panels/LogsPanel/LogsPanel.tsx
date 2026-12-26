import { Activity, memo, useEffect, useLayoutEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { UsagePanelView } from "./UsagePanelView";
import { useUsage } from "../../../lib/usage";
import { Logs } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useLayout, type LogsTab } from "../../../lib/stores/layout";
import { AgentLogPanelView } from "./AgentLogPanelView";
import { CompletionLogPanelView } from "./CompletionLogPanelView";
import { DaemonTestPanelView } from "./DaemonTestPanelView";
import { FocusLogPanelView } from "./FocusLogPanelView";
import { SessionsPanelView } from "./SessionsPanelView";
import { WorktreeLogPanelView } from "./WorktreeLogPanelView";

const tabs = ["completion", "focus", "worktree", "daemon", "daemonTest", "paseo", "sessions", "usage", "processes"] as const;
const labels: Record<LogsTab, string> = { completion: "Completion", focus: "Focus", worktree: "Tree Name Logs", daemon: "ce-ade", daemonTest: "ce-ade Test", paseo: "Paseo", sessions: "Sessions", usage: "Usage", processes: "Processes" };

type Props = { project: string | null; instance?: string; visible?: boolean };

function Retained({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  useLayoutEffect(() => { if (active) setVisited(true); }, [active]);
  return active || visited ? <Activity mode={active ? "visible" : "hidden"}>{children}</Activity> : null;
}

export const LogsPanel = memo(function LogsPanel({ project, instance, visible = true }: Props) {
  const scope = instance ? instance + "-" : "";
  const id = scope + "logs";
  // Editor copies can inspect a different log while the rail keeps its saved selection.
  const [editorTab, setEditorTab] = useState(() => useLayout.getState().logsTab);
  const tab = useLayout(state => instance ? editorTab : state.logsTab);
  const resources = useUsage(visible && (tab === "usage" || tab === "processes"));
  useEffect(() => {
    if (!visible) return;
    const selected = document.getElementById(id + "-tab-" + tab);
    const list = selected?.parentElement;
    if (!selected || !list) return;
    const reveal = () => {
      const button = selected.getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      if (button.right > bounds.right) list.scrollLeft += Math.ceil(button.right - bounds.right);
      else if (button.left < bounds.left) list.scrollLeft -= Math.ceil(bounds.left - button.left);
    };
    const timer = window.setTimeout(reveal, 0);
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    observer.observe(selected);
    return () => { window.clearTimeout(timer); observer.disconnect(); };
  }, [visible, id, tab]);

  function select(next: LogsTab) {
    if (instance) setEditorTab(next);
    else useLayout.getState().update({ logsTab: next });
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
      : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
      : event.key === "ArrowRight" ? (index + 1) % tabs.length : null;
    if (next === null) return;
    event.preventDefault();
    select(tabs[next]);
    document.getElementById(id + "-tab-" + tabs[next])?.focus();
  }

  return (
    <section id={id + "-panel"} aria-labelledby={id + "-title"} data-text-find=""
      className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto text-xs [&_button]:focus-visible:outline-1 [&_button]:focus-visible:outline-sky-500">
      <header id={id + "-header"} className="flex shrink-0 flex-col border-b border-zinc-800 @min-[600px]:flex-row">
        <h2 id={id + "-title"} className="flex h-8 items-center gap-2 px-3 font-medium text-zinc-200">
          <Logs id={id + "-icon"} size={14} aria-hidden="true" className="text-zinc-400" />
          Logs
        </h2>
        <div id={id + "-tabs"} role="tablist" aria-labelledby={id + "-title"}
          className="flex min-w-0 overflow-x-auto px-1">
          {tabs.map((item, index) => (
            <button id={id + "-tab-" + item} key={item} type="button" role="tab"
              aria-selected={tab === item} aria-controls={id + "-view-" + item} tabIndex={tab === item ? 0 : -1}
              onClick={() => select(item)} onKeyDown={event => navigate(event, index)}
              className={cn("h-7 shrink-0 border-b-2 px-2 font-medium focus-visible:-outline-offset-2 @min-[450px]:h-8",
                tab === item ? "border-sky-500 text-zinc-100" : "border-transparent text-zinc-400 hover:text-zinc-200")}>
              {labels[item]}
            </button>
          ))}
        </div>
      </header>
      {tabs.map(item => (
        <div id={id + "-view-" + item} key={item} role="tabpanel" aria-labelledby={id + "-tab-" + item}
          tabIndex={0} hidden={tab !== item} className={cn(
            "flex min-w-0 flex-1 flex-col focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-sky-500 [&[hidden]]:hidden",
            item === "completion" ? "min-h-52 @min-[360px]:min-h-36 @min-[600px]:min-h-28" : "min-h-20",
          )}>
          <Retained active={visible && tab === item}>
            {item === "completion" ? <CompletionLogPanelView key={project} scope={scope} project={project} />
              : item === "focus" ? <FocusLogPanelView scope={scope} />
              : item === "worktree" ? <WorktreeLogPanelView scope={scope} />
              : item === "daemonTest" ? <DaemonTestPanelView scope={scope} project={project} inEditor={Boolean(instance)} />
              : item === "sessions" ? <SessionsPanelView key={project} root={id} project={project} />
              : item === "usage" || item === "processes"
                ? <UsagePanelView state={resources} id={id + "-resources-" + item} showProcesses={item === "processes"} />
              : <AgentLogPanelView key={project} scope={scope} runtime={item} />}
          </Retained>
        </div>
      ))}
    </section>
  );
});
