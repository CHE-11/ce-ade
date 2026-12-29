import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUpDown, ChevronDown, ChevronUp, Star } from "lucide-react";
import type { AiChatModel } from "../../../../types/git";
import { aiChatModelDomId } from "@/lib/ai-chat-models";
import { cn } from "@/lib/cn";
import {
  capabilityName, emptyFilters, gatewayRow, groupModels, modelHq, nextGatewaySort, regionName,
  updateDisabledModels, type GatewayFilterKey, type GatewaySort,
} from "@/lib/gateway-models";
import { ModelInputs } from "../ModelInputs";
import { GatewayFilter } from "./GatewayFilter";
import { ModelCombobox, ModelPrice } from "./ModelCombobox";
import { ModelGroupToggle } from "./ModelGroupToggle";

const coverage: Record<string, string> = { all: "All", some: "Some", none: "None" };
const actions = "rounded px-2 py-1 text-xs text-sky-400 hover:bg-sky-500/10 disabled:text-zinc-500 disabled:hover:bg-transparent";

const columns: [GatewaySort["column"], string, string][] = [
  ["enabled", "Enabled", "w-22"], ["model", "Model", "w-52"], ["provider", "Provider", "w-28"],
  ["price", "Price", "w-32"], ["hq", "HQ", "w-24"], ["noTraining", "No training", "w-25"],
  ["zdr", "ZDR", "w-16"], ["regions", "Inference", "w-25"], ["tags", "Capabilities", "w-32"],
  ["release", "Released", "w-24"], ["updated", "Updated", "w-24"],
];

type Props = {
  models: AiChatModel[];
  busy: boolean;
  loading: boolean;
  hidden: Set<string>;
  selected: string;
  onHiddenChange: (ids: string[]) => void;
  onDefault: (id: string) => void;
};

export function GatewayModelTable({ models, busy, loading, hidden, selected, onHiddenChange, onDefault }: Props) {
  const [filters, setFilters] = useState(emptyFilters);
  const [group, setGroup] = useState(["provider"]);
  const [sort, setSort] = useState<GatewaySort | null>(null);
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    scroll.current?.scrollTo({ top: 0 });
  }, [group, filters, sort]);
  const rows = useMemo(() => models.map(gatewayRow), [models]);
  const choices = rows.filter(row => !hidden.has(row.id))
    .map(row => ({ inputPerMillion: NaN, outputPerMillion: NaN, ...row }));
  const current = choices.find(row => row.id === selected)?.id ?? choices[0]?.id ?? "";
  const groups = groupModels(rows, hidden, filters, group, sort);
  const shown = groups.flatMap(([, matches]) => matches);
  const editable = shown.filter(row => row.id !== current);
  const change = (ids: string[], enabled: boolean) => {
    onHiddenChange(updateDisabledModels(hidden, ids, enabled, current));
  };
  const options = (values: string[], format = (value: string) => value) =>
    Object.fromEntries([...new Set(values)].sort((a, b) => format(a).localeCompare(format(b))).map((key) => [key, format(key)]));
  const bind = (name: GatewayFilterKey) => ({
    name, value: filters[name], onChange: (value: string[]) => setFilters({ ...filters, [name]: value }),
  });

  return (
    <div id="ai-chat-settings-models-toolbar" className="mt-3 min-w-0 space-y-2">
      <div id="ai-chat-settings-models-default" className="flex flex-wrap items-center gap-2">
        <span id="ai-chat-settings-models-default-label" className="text-xs text-zinc-400">Default model</span>
        <ModelCombobox id="ai-chat-settings-models-default-input" title="Default model" dense
          models={choices} value={current} loading={loading} disabled={busy || !choices.length}
          allowCustom={false} allowEmpty={false} emptyLabel="No enabled models" onChange={onDefault}
          className="min-w-0 max-w-full flex-1" />
        <span id="ai-chat-settings-models-count" role="status" className="text-xs tabular-nums text-zinc-400">
          {loading ? "Loading…" : `${choices.length} of ${rows.length} enabled`}
        </span>
      </div>
      <div id="gateway-filters" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] items-end gap-2">
        <input id="ai-chat-settings-models-search" type="search" className="col-span-full h-7 min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-xs text-zinc-100 outline-none focus:border-sky-500" placeholder="Search models, providers or HQ countries" aria-label="Search Gateway models"
          value={filters.query} onChange={(e) => setFilters({ ...filters, query: e.target.value })} />
        <GatewayFilter name="group" label="Group by" value={group} onChange={setGroup} options={{ provider: "Provider", hq: "HQ country" }} />
        <GatewayFilter label="Provider" {...bind("provider")} options={options(rows.map((row) => row.provider))} />
        <GatewayFilter label="HQ country" {...bind("hq")} options={options(rows.map((row) => modelHq(row.provider)))} />
        <GatewayFilter label="Availability" {...bind("status")} options={{ enabled: "Enabled", disabled: "Disabled" }} />
        <GatewayFilter label="No training" {...bind("noTraining")} options={coverage} />
        <GatewayFilter label="ZDR" {...bind("zdr")} options={coverage} />
        <GatewayFilter label="Regional inference" {...bind("region")} options={options(rows.flatMap((row) => row.regions), regionName)} />
        <GatewayFilter label="Capabilities (match all)" {...bind("capability")} options={options(rows.flatMap((row) => row.tags), capabilityName)} />
      </div>
      <div id="gateway-actions" className="flex flex-wrap items-center gap-1">
        <button id="gateway-clear" type="button" className={cn(actions, "mr-auto")} onClick={() => setFilters(emptyFilters)}>Clear filters</button>
        <span id="gateway-matches" role="status" className="text-xs tabular-nums text-zinc-400">{shown.length} matches</span>
        {[true, false].map((enabled) => (
          <button id={enabled ? "ai-chat-settings-models-enable-all" : "ai-chat-settings-models-disable-all"} key={String(enabled)} type="button" className={actions}
            disabled={busy || !editable.some((row) => hidden.has(row.id) === enabled)}
            onClick={() => change(editable.map((row) => row.id), enabled)}>
            {enabled ? "Enable" : "Disable"} filtered
          </button>
        ))}
      </div>
      <div id="ai-chat-settings-models-list" ref={scroll} className="@container max-h-[32rem] overflow-auto scroll-pt-10 rounded-lg border border-zinc-800">
        <table id="gateway-table" aria-label="Gateway model availability" className="w-full min-w-[74rem] table-fixed text-left text-xs text-zinc-300">
          <thead id="gateway-columns" className="sticky top-0 z-10 bg-zinc-800 text-zinc-300">
            <tr id="gateway-head">
              {columns.map(([column, title, width], index) => {
                const direction = sort?.column === column ? sort.direction : "none";
                const Icon = direction === "none" ? ArrowUpDown : direction === "ascending" ? ChevronUp : ChevronDown;
                const id = `gateway-column-${index}`;
                return (
                  <th id={id} key={column} scope="col" aria-sort={direction}
                    className={cn("font-medium", width, column === "model" && "@md:sticky @md:left-0 @md:bg-zinc-800")}>
                    <button
                      id={`${id}-sort`}
                      type="button"
                      className={cn("flex w-full items-center gap-1 px-1.5 py-2 text-left hover:bg-zinc-700 focus-visible:outline-sky-400 -outline-offset-2", direction !== "none" && "text-sky-300")}
                      onClick={() => setSort((current) => nextGatewaySort(current, column))}
                    >
                      {title}
                      <Icon id={`${id}-icon`} className={cn("size-3 shrink-0", direction === "none" && "text-zinc-400")} aria-hidden />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          {groups.map(([key, members]) => {
            const groupId = `gateway-group-${encodeURIComponent(key)}`;
            const ids = members.filter(row => row.id !== current).map(row => row.id);
            const enabledCount = ids.filter(id => !hidden.has(id)).length;
            return (
              <tbody id={groupId} key={key} className="divide-y divide-zinc-800">
                {key && (
                  <tr id={groupId + "-header"} className="bg-zinc-900">
                    <th id={groupId + "-label"} colSpan={columns.length} scope="rowgroup" className="py-1.5 text-left font-medium">
                      <div id={groupId + "-controls"} className="sticky left-0 flex w-fit items-center gap-2 px-3">
                        <ModelGroupToggle id={groupId + "-toggle"} disabled={busy || !ids.length}
                          checked={enabledCount === ids.length} indeterminate={enabledCount > 0 && enabledCount < ids.length}
                          label={`Enable matching ${key} models`} onChange={enabled => change(ids, enabled)} />
                        {key}
                      </div>
                    </th>
                  </tr>
                )}
                {members.map(row => {
                  const id = aiChatModelDomId("vercel", row.id);
                  const isDefault = current === row.id;
                  const enabled = !hidden.has(row.id);
                  return (
                    <tr id={id} key={row.id} className={cn("hover:bg-zinc-800/40 focus-within:bg-zinc-800/40", isDefault && "bg-sky-500/10")}>
                      <td id={id + "-state"} className="px-2">
                        <div id={id + "-actions"} className="flex items-center gap-2 px-1">
                          <input id={id + "-show"} type="checkbox" aria-label={`Enable ${row.id}`}
                            className="size-3.5 cursor-pointer accent-sky-500 disabled:cursor-not-allowed disabled:opacity-60"
                            checked={enabled} disabled={busy || isDefault}
                            onChange={event => change([row.id], event.currentTarget.checked)} />
                          <button id={id + "-default"} type="button" disabled={busy || !enabled || isDefault}
                            aria-pressed={isDefault} aria-label={`Set ${row.id} as default`}
                            title={isDefault ? "Default model" : `Set ${row.id} as default`} onClick={() => onDefault(row.id)}
                            className={cn("grid size-6 place-items-center rounded text-zinc-400 enabled:hover:bg-zinc-800 enabled:hover:text-sky-300", isDefault && "text-sky-400")}>
                            <Star id={id + "-star"} size={14} fill={isDefault ? "currentColor" : "none"} />
                          </button>
                        </div>
                      </td>
                      <th id={id + "-name"} scope="row" className="wrap-anywhere px-2 py-2 font-normal @md:sticky @md:left-0 @md:bg-zinc-950">
                        <span id={id + "-title"} className={cn("font-medium", enabled ? "text-zinc-100" : "text-zinc-400")}>{row.name}</span>
                        {isDefault && <span id={id + "-default-badge"} className="ml-2 text-sky-300">Default</span>}
                        <p id={id + "-id"} className="break-all font-mono text-[11px] text-zinc-400">{row.id}</p>
                        <ModelInputs id={id + "-inputs"} model={row} />
                      </th>
                      <td id={id + "-provider"} className="break-words px-2">{row.provider}</td>
                      <td id={id + "-cost"} className="px-2" title={row.estimatedFrom ? `Estimate from ${row.estimatedFrom}` : undefined}>
                        {row.inputPerMillion != null && row.outputPerMillion != null
                          ? <ModelPrice id={id} model={{ ...row, inputPerMillion: row.inputPerMillion, outputPerMillion: row.outputPerMillion }} />
                          : "—"}
                      </td>
                      <td id={`${id}-hq`} className="px-2 py-2 text-zinc-300">{modelHq(row.provider)}</td>
                      {[row.noTraining, row.zdr].map((value, i) => (
                        <td id={`${id}-privacy-${i}`} key={i} className={cn("px-2", value === "all" && "text-emerald-400", value === "some" && "text-amber-300")}>{coverage[value] ?? "—"}</td>
                      ))}
                      <td id={`${id}-regions`} className="px-2" title={row.regions.map(regionName).join(", ")}>{row.regions.join(", ").toUpperCase() || "—"}</td>
                      <td id={id + "-tags"} className="break-words px-2 py-2 text-[11px]">{row.tags.map(capabilityName).join(", ") || "—"}</td>
                      <td id={id + "-release"} className="px-2 tabular-nums">{row.releaseDate || "—"}</td>
                      <td id={id + "-updated"} className="px-2 tabular-nums">{row.lastUpdated || "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            );
          })}
        </table>
        {!shown.length && (
          <p id="ai-chat-settings-models-empty" role="status" className="sticky left-0 p-5 text-center text-xs text-zinc-400">
            {loading ? "Loading models…" : rows.length ? "No models match these filters." : "No models reported. Refresh to retry."}
          </p>
        )}
      </div>
      <p id="gateway-legend" className="text-xs leading-4 text-zinc-400">
        Prices are USD per million input / output tokens, sorted by output price. HQ refers to the model creator. No training and zero data retention (ZDR)
        show reported coverage across hosting providers. A dash means no data. Filters do not change routing.
      </p>
    </div>
  );
}
