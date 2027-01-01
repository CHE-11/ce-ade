import { CircleAlert, Laptop, Layers, Monitor, MonitorDot } from "lucide-react";
import type { ConnectDevice } from "../../../../../types/git";
import { useWaitingCount } from "@/lib/agent/waiting-requests";
import { cn } from "@/lib/cn";
import { useComputerLink, useComputers } from "@/lib/connect/computers";
import { useConnect } from "@/lib/stores/connect";
import { Combobox } from "../../Combobox";

export const ALL_COMPUTERS_VALUE = "__all__";

function WatchComputer({ id }: { id: string }) {
  useComputerLink(id);
  return null;
}

function Attention({ id, count, partial }: { id: string; count?: number; partial?: boolean }) {
  const description = count === undefined ? "Request count unavailable" :
    (partial ? "At least " : "") + count + (count === 1 ? " request needs attention" : " requests need attention");
  return <span id={id} title={description}
    className={cn("inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 text-[11px] font-medium tabular-nums",
      count ? "bg-amber-500/10 text-amber-400" : "text-zinc-400")}>
    <CircleAlert id={id + "-icon"} size={13} aria-hidden/>
    <span id={id + "-number"} aria-hidden>{count === undefined ? "—" : count + (partial ? "+" : "")}</span>
    <span id={id + "-description"} className="sr-only">{description}</span>
  </span>;
}

export function ComputerSelector({ computers, value, onChange }: {
  computers: ConnectDevice[];
  value: string;
  onChange?: (value: string) => void;
}) {
  const local = useWaitingCount();
  const name = useConnect(state => state.view?.name);
  const links = useComputers();
  const total = computers.length + 1;
  const waiting = computers.reduce((sum, device) => sum + (links[device.id]?.waiting ?? 0), local);
  const partial = computers.some(device => links[device.id]?.waiting === undefined);
  const selected = value === ALL_COMPUTERS_VALUE
    ? "All Computers"
    : computers.find(device => device.id === value)?.name ?? "This computer";
  const summary = selected + " · " + total + " computers · " + waiting +
    (waiting === 1 ? " request needs attention" : " requests need attention") +
    (partial ? " (some computers haven’t reported)" : "");

  return <>
    {computers.map(device => <WatchComputer key={device.id} id={device.id}/>)}
    <Combobox id="projects-host" aria-label={"Computer, " + summary} title={summary} value={value}
      className="mx-2 my-1 h-8 shrink-0 gap-1.5 border-zinc-800 bg-zinc-900 px-2 text-[12px]"
      onValueChange={next => onChange ? onChange(next) : useConnect.setState({ remote: next })}
      renderValue={(_, label) => <>
        <span id="projects-host-count" title={total + " computers"} className="inline-flex shrink-0 items-center gap-1 border-r border-zinc-700 pr-2 text-[11px] tabular-nums text-zinc-300">
          <Monitor id="projects-host-count-icon" size={14} aria-hidden/>{total}
        </span>
        <span id="projects-host-label" className="min-w-0 flex-1 truncate">{label}</span>
        <Attention id="projects-host-attention" count={waiting} partial={partial}/>
      </>}
      renderOption={(device, label) => {
        const all = device === ALL_COMPUTERS_VALUE;
        const id = all ? "projects-all" : device ? "projects-remote-" + device : "projects-local";
        const link = all || !device ? undefined : links[device];
        const online = link?.session?.online;
        const Icon = all ? Layers : !device ? Laptop : online ? MonitorDot : Monitor;
        const detail = all ? total + " computers" : !device ? name || "Local" : online ? "Connected" : link?.status ?? "Connecting…";
        return <>
          <Icon id={id + "-icon"} size={16} aria-hidden className={cn("shrink-0", device === value ? "text-sky-400" : "text-zinc-400")}/>
          <span id={id + "-info"} className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span id={id + "-name"} className="wrap-anywhere text-[12px]">{label}</span>
            <span id={id + "-detail"} className="wrap-anywhere text-[11px] font-normal text-zinc-400">{detail}</span>
          </span>
          <Attention id={id + "-attention"} count={all ? waiting : device ? link?.waiting : local} partial={all ? partial : undefined}/>
        </>;
      }}>
      <option id="projects-all" value={ALL_COMPUTERS_VALUE}>All Computers</option>
      <option id="projects-local" value="">This computer</option>
      {computers.map(device => <option id={"projects-remote-" + device.id} key={device.id} value={device.id}>{device.name}</option>)}
    </Combobox>
  </>;
}
