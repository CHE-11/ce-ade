import { Activity, useState, type KeyboardEvent } from "react";
import { Logs } from "lucide-react";
import { cn } from "../../../lib/cn";
import { useLayout, type LogsTab } from "../../../lib/stores/layout";
import { AgentLogPanelView } from "./AgentLogPanelView";
import { CompletionLogPanelView } from "./CompletionLogPanelView";
import { FocusLogPanelView } from "./FocusLogPanelView";
import { SessionsPanelView } from "./SessionsPanelView";

const tabs = ["completion", "focus", "paseo", "acpx", "sessions"] as const;
const labels: Record<LogsTab, string> = { completion: "Completion", focus: "Focus", paseo: "Paseo", acpx: "ACPX", sessions: "Sessions" };

type Props = { project: string | null; instance?: string; visible?: boolean };

export function LogsPanel({ project, instance, visible = true }: Props) {
  const scope = instance ? instance + "-" : "";
  const id = scope + "logs";
  // Editor copies can inspect a different log while the rail keeps its saved selection.
  const [editorTab, setEditorTab] = useState(() => useLayout.getState().logsTab);
  const tab = useLayout(state => instance ? editorTab : state.logsTab);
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
      <header id={id + "-header"} className="flex shrink-0 flex-col border-b border-zinc-800 @min-[450px]:flex-row">
        <h2 id={id + "-title"} className="flex h-8 items-center gap-2 px-3 font-medium text-zinc-200">
          <Logs id={id + "-icon"} size={14} aria-hidden="true" className="text-zinc-400" />
          Logs
        </h2>
        <div id={id + "-tabs"} role="tablist" aria-labelledby={id + "-title"}
          className="grid grid-cols-2 px-1 @min-[240px]:grid-cols-3 @min-[350px]:flex">
          {tabs.map((item, index) => (
            <button id={id + "-tab-" + item} key={item} type="button" role="tab"
              aria-selected={tab === item} aria-controls={id + "-view-" + item} tabIndex={tab === item ? 0 : -1}
              onClick={() => select(item)} onKeyDown={event => navigate(event, index)}
              className={cn("h-7 border-b-2 px-2 font-medium focus-visible:-outline-offset-2 @min-[450px]:h-8",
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
          <Activity mode={visible && tab === item ? "visible" : "hidden"}>
            {item === "completion" ? <CompletionLogPanelView key={project} scope={scope} project={project} />
              : item === "focus" ? <FocusLogPanelView scope={scope} />
              : item === "sessions" ? <SessionsPanelView key={project} root={id} project={project} />
              : <AgentLogPanelView key={project} scope={scope} runtime={item} />}
          </Activity>
        </div>
      ))}
    </section>
  );
}
