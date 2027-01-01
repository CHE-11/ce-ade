import { Folder, Laptop, Monitor } from "lucide-react";
import { useEffect, useMemo } from "react";
import { Combobox } from "../Combobox";
import { useConnect } from "@/lib/stores/connect";
import { useProjects } from "@/lib/stores/projects";
import { useComputerLink } from "@/lib/connect/computers";
import { matchingWorkspace, sharedProjects, useHostOptions, type RemoteDraft } from "@/lib/connect/host-composer";
import { builtinAgentLabel, selectableAgents } from "@/lib/agent-models";
import { useSettings } from "@/lib/stores/settings";
import { useComposerQuotas } from "./ComposerQuotas";
import { sameProject } from "@/lib/paths";

const trigger = "h-6 gap-1 justify-self-start rounded border-transparent bg-transparent px-1 text-xs font-normal text-zinc-200 enabled:hover:border-transparent";

export function ChatComputer({ id, host = "", onChange, locked }: {
  id: string; host?: string; onChange?: (host: string) => void; locked?: string;
}) {
  const devices = useConnect(state => state.view?.devices);
  const computers = devices?.filter(device => device.role === "agent") ?? [];
  const paired = computers.find(device => device.id === host);
  const label = host ? paired?.name || "Unavailable computer" : "This computer";
  const icon = (value: string) => value ? <Monitor size={14} aria-hidden className="shrink-0"/> : <Laptop size={14} aria-hidden className="shrink-0"/>;
  if (!onChange) return <span id={id} tabIndex={0} title={label + " · Start a new chat to change computers"}
    className="inline-flex h-6 min-w-0 max-w-full items-center gap-1 rounded px-1 text-zinc-400 focus-visible:outline-sky-500">
    {icon(host)}<span id={id + "-label"} className="truncate">{label}</span>
  </span>;
  return <Combobox id={id} value={host} aria-label={"Run chat on " + label} disabled={!!locked}
    title={locked || "Run chat on " + label + (computers.length ? "" : " · Pair another computer in Connect")}
    className={trigger} iconFor={icon} onValueChange={next => {
      onChange(next);
      // The two composers have different controls. Keep Tab on the replacement picker.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) document.getElementById(id)?.focus({ preventScroll: true });
      });
    }}>
    <option id={id + "-local"} value="">This computer</option>
    {host && !paired && <option id={id + "-missing"} value={host} disabled>{label}</option>}
    {computers.map(device => <option id={id + "-" + device.id} key={device.id} value={device.id}>{device.name}</option>)}
  </Combobox>;
}

export function useRemoteDestination(sid: (name: string) => string, project: string, preferred: string,
  draft: RemoteDraft, change: (draft?: RemoteDraft) => void, blocked?: string) {
  const { host } = draft;
  const device = useConnect(state => state.view?.devices.find(d => d.role === "agent" && d.id === host));
  const link = useComputerLink(device ? host : "", true);
  const { catalog, session } = link;
  const local = useProjects(state => state.projects.find(row => row.localPath && sameProject(row.path, project)));
  const rows = useMemo(() => catalog ? sharedProjects(catalog) : [], [catalog]);
  const rules = useSettings(state => state.agents.modelIgnore);
  const providers = useMemo(() => selectableAgents(catalog?.providers ?? [], null, null, rules), [catalog, rules]);
  // Pin both choices as IDs. A refresh must not silently substitute a different folder or provider.
  useEffect(() => {
    if (!catalog || !session?.online || draft.workspace !== undefined) return;
    change({ ...draft, workspace: matchingWorkspace(rows, local ?? { id: "", name: "", path: project }),
      provider: providers.includes(preferred) ? preferred : providers[0] });
  }, [catalog, session, draft, change, rows, local, project, preferred, providers]);
  const agent = draft.provider ?? "";
  const space = rows.find(row => row.id === draft.workspace);
  const options = useHostOptions(host, session, catalog, agent, draft, true);
  const issue = blocked || (!device ? "This computer is no longer paired. Choose another computer."
    : !session?.online ? link.status : link.error || (!catalog ? "Loading shared projects…"
    : !rows.length ? "No shared projects. Share a project in Connect on that computer."
    : !catalog.providers.length ? "Install an agent on that computer to start a chat."
    : !providers.length ? "Check Model Ignore in AI Agent settings to allow a provider."
    : !space ? "Choose a shared project to continue."
    : options.invalid ? "Choose an available provider, model, thinking level and mode." : ""));
  const id = sid("agent-shared-project");
  const projects = <>
    <div id={sid("agent-projects")} className="grid grid-cols-2 items-center gap-1 px-2 pb-2 text-xs">
      <ChatComputer id={sid("agent-computer")} host={host} onChange={next => change(next ?
        { host: next, mode: draft.mode, model: "", thinking: null } : undefined)}/>
      <Combobox id={id} value={space?.id ?? ""} placeholder="Choose project" aria-label="Shared project"
        title={space?.path || "Choose a shared project"} className={trigger + " justify-self-end"} disabled={!rows.length || !session?.online}
        iconFor={() => <Folder size={14} aria-hidden className="shrink-0"/>}
        onValueChange={workspace => change({ ...draft, workspace })}
        renderOption={(value, label) => <span className="min-w-0 flex-1 wrap-anywhere">
          {label}<span className="block text-[11px] font-normal text-zinc-400">{rows.find(row => row.id === value)?.path}</span>
        </span>}>
        {rows.map(row => <option id={id + "-" + row.id} key={row.id} value={row.id}>{row.label}</option>)}
      </Combobox>
    </div>
    {(issue || options.probe?.error) && <p id={id + "-status"} role="status" className="px-2 pb-2 text-xs text-zinc-400">
      {issue || options.probe?.error}
      {session?.online && <button id={id + "-retry"} type="button" className="ml-2 rounded text-sky-400 hover:underline focus-visible:outline-sky-500"
        onClick={() => link.error || !options.probe?.error ? link.refresh() : link.probeModels(agent, true)}>Refresh</button>}
    </p>}
  </>;
  const quotas = useComposerQuotas(providers, link);
  const providerPicker = <Combobox id={sid("agent-picker")} className={trigger + " max-w-36"} value={options.installed ? agent : ""}
    aria-label="Agent on selected computer" placeholder="Choose provider" disabled={!providers.length}
    renderOption={(provider, label, id) => {
      const limit = quotas.get(provider)?.provider;
      return <span title={limit?.detail} className="min-w-0 flex-1 truncate">{label}
        {limit && <span id={id + "-quota"} className={"block truncate text-[11px] " + (limit.disabled ? "" : "text-amber-400")}>{limit.note}</span>}
      </span>;
    }}
    onValueChange={provider => change({ ...draft, provider, model: "", thinking: null, fast: false })}>
    {providers.map(provider => <option key={provider} value={provider} disabled={quotas.get(provider)?.provider?.disabled}>
      {builtinAgentLabel(provider)}
    </option>)}
  </Combobox>;
  return { link, projects, providerPicker, agent, space, issue, quotas, ...options };
}
