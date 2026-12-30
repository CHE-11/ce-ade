import { useEffect, useState } from "react";
import { Monitor, Server, WifiOff } from "lucide-react";
import { exchange, selectComputer, useComputers } from "@/lib/stores/remote-computers";
import { projectGitAccess } from "@/lib/git-client";
import { chatBlock, connectedRepositories, localRole, ownerKey, permits } from "@/lib/remote/protocol";
import { Combobox } from "../Combobox";
export function useComputerAccess(project: string | null, repos: string[] = []) {
  const scope = JSON.stringify([project, ...repos]);
  const [result, setResult] = useState<{ scope: string; reason: string; repo?: string }>();
  useEffect(() => {
    if (!project) return;
    let generation = 0;
    const candidates = [project, ...connectedRepositories(project, repos)];
    async function refresh() {
      const request = ++generation;
      let reason = "Local only (not a Git repo)";
      for (const repo of candidates) {
        try {
          const access = await projectGitAccess(repo);
          if (request !== generation) return;
          if (access === "withRemote") {
            setResult({scope, repo, reason: ""});
            return;
          }
          if (access === "localOnly") reason = "Local only (no Git remote)";
        } catch {
          if (request !== generation) return;
          reason = "Local only (Git check failed)";
        }
      }
      setResult({scope, reason});
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { generation++; window.removeEventListener("focus", refresh); };
  }, [scope]);
  return result?.scope === scope ? result : undefined;
}

type Target = { project: string; agent: string; session: string; recordId?: string | null; id: string };
export function ExecutionComputerPicker({ id, project, agent, session, recordId, repos, onSwitch, value = "" }: Target & {
  onSwitch?: (id:string) => void; repos?: string[]; value?: string;
}) {
  useComputers(s => s.hasDevices ? s.version : 0);
  const agents = exchange.devices.filter(d => localRole(d) === "Controller");
  const reason = useComputerAccess(agents.length && !value ? project : null, repos)?.reason ?? "Checking Git…";
  if (!agents.length && !value) return null;
  if (reason && !value) return <span id={id+"-reason"} tabIndex={0} aria-label={reason}
    title={reason + ". Remote chats require a Git repository with a configured remote."}
    className="min-w-0 cursor-not-allowed rounded focus-visible:outline-sky-500">
    <button id={id} role="combobox" aria-label={"Execution computer. " + reason} aria-expanded={false}
      type="button" disabled className="pointer-events-none flex h-6 max-w-full items-center gap-1 px-1 text-xs text-zinc-400">
      <Monitor size={14} className="shrink-0"/><span id={id+"-local"} className="truncate">{reason}</span>
    </button>
  </span>;
  return <Combobox
    id={id}
    aria-label="Execution computer"
    className="h-6 max-w-48 gap-1 rounded border-0 bg-transparent px-1 font-normal text-zinc-200"
    value={value}
    searchable={agents.length >= 5}
    iconFor={computer => {
      if (!computer) return <Monitor aria-hidden size={14} className="shrink-0 text-zinc-400" />;
      return exchange.links.has(computer)
        ? <Server aria-hidden size={14} className="shrink-0 text-sky-400" />
        : <WifiOff aria-hidden size={14} className="shrink-0 text-zinc-400" />;
    }}
    onValueChange={computer => onSwitch ? onSwitch(computer) : selectComputer(ownerKey(project, agent, session, recordId), computer, project)}
  >
    <option id={id+"-local"} value="">This computer (local)</option>
    <optgroup id={id+"-agents"} label="Paired Agents">
      {value && !agents.some(d => d.id === value) && <option id={id+"-unavailable"} value={value} disabled>Agent unavailable</option>}
      {agents.map(d => <option id={id+"-"+d.id} key={d.id} value={d.id}>
        {d.name}{!exchange.links.has(d.id) ? " · Offline" : !permits(d, "sendPrompt") ? " · Chats off" : chatBlock(exchange.readiness.get(d.id)) ? " · Setup needed" : ""}
      </option>)}
    </optgroup>
  </Combobox>;
}
