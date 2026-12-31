import { open as openFolder } from "@tauri-apps/plugin-dialog";
import { Check, ChevronRight, FolderOpen, ListFilter, Puzzle } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ManagedPlugin, PluginPreview } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { pluginCancel, pluginChange, pluginPreview } from "../../../lib/git-client";
import { matchPlugin, pluginEnabled, pluginSkillLabel } from "../../../lib/plugins/configuration";
import { useAgents } from "../../../lib/stores/agents";
import { usePlugins } from "../../../lib/stores/plugins";

const iconButton = "flex size-6 shrink-0 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200 focus-visible:outline-sky-500 disabled:opacity-40";

/** The row button that opened a plugin. Focus returns here when its details close. */
export function pluginRowId(id: string) {
  return `plugins-open-${encodeURIComponent(id)}`;
}

/** Installed local entries intentionally omit the machine-specific source path. */
export async function previewFolder() {
  const folder = await openFolder({ directory: true, multiple: false, title: "Choose a plugin folder containing skills" });
  return folder ? pluginPreview("local:" + folder) : null;
}

type Props = {
  sid: (id: string) => string;
  project: string | null;
  searchTerm: string;
  showDescriptions: boolean;
  alone: boolean;
  onOpen: (preview: PluginPreview) => void;
};

/** Installed plugins, listed below the skills in the same panel. */
export function PluginListPanelView({ sid, project, searchTerm, showDescriptions, alone, onOpen }: Props) {
  const items = usePlugins((state) => state.items);
  const busy = usePlugins((state) => state.busy);
  const run = usePlugins((state) => state.run);
  const agent = useAgents((state) => state.active.agent);
  const [onlyActive, setOnlyActive] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());

  const visible = items.flatMap((item) => {
    if (onlyActive && !pluginEnabled(item.config, project ?? "", agent)) return [];
    const match = matchPlugin(item, searchTerm);
    return match ? [{ item, ...match }] : [];
  });

  const inspectFolder = () => run("Inspecting plugin", async () => {
    const preview = await previewFolder();
    if (preview) onOpen(preview);
  });

  const toggle = (id: string) => setExpanded((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const setEnabled = ({ current, config }: ManagedPlugin) =>
    void run("Saving", () => pluginChange(current.info.id, "save", { ...config, enabled: !config.enabled }));

  let empty: ReactNode = null;
  if (visible.length === 0) {
    if (searchTerm) empty = "No matching plugins.";
    else if (onlyActive) empty = `No plugins enabled for ${agent}.`;
    else empty = busy === "Loading" ? "Loading plugins…" : "No plugins installed. Choose a local folder containing skills/<name>/SKILL.md.";
  }

  return (
    <section id={sid("plugins-section")} aria-labelledby={sid("plugins-title")} className={cn("pb-2", !alone && "mt-1 border-t border-zinc-800 pt-1")}>
      <div id={sid("plugins-header")} className="flex h-8 items-center gap-1 pr-2 pl-3">
        <h3 id={sid("plugins-title")} className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">Plugins</h3>
        {items.length > 0 && (
          <button
            id={sid("plugins-filter")}
            type="button"
            aria-pressed={onlyActive}
            aria-label={`Show only plugins enabled for ${agent}`}
            title={`Show only plugins enabled for ${agent}`}
            onClick={() => setOnlyActive(!onlyActive)}
            className={cn(iconButton, onlyActive && "bg-zinc-800 text-sky-300")}
          >
            <ListFilter id={sid("plugins-filter-icon")} size={13} />
          </button>
        )}
        <button
          id={sid("plugins-folder")}
          type="button"
          disabled={!!busy}
          aria-label="Choose local plugin folder"
          title="Choose local plugin folder"
          onClick={() => void inspectFolder()}
          className={cn(iconButton, alone && "w-auto gap-1.5 px-1.5 text-xs text-zinc-300")}
        >
          <FolderOpen id={sid("plugins-folder-icon")} size={14} />
          {alone && "Choose local folder"}
        </button>
      </div>
      <PluginStatus sid={sid} />
      {empty && <p id={sid("plugins-empty")} className="px-3 py-1 text-xs text-zinc-600">{empty}</p>}
      {visible.map(({ item, skills, bySkill }) => {
        const { info, selected } = item.current;
        const key = encodeURIComponent(info.id);
        const enabled = pluginEnabled(item.config, project ?? "", agent);
        const open = skills.length > 0 && (expanded.has(info.id) || bySkill);
        const detail = [
          selected.length ? `${selected.length} ${selected.length === 1 ? "skill" : "skills"}` : "No skills",
          ...(item.config.mcp ? ["MCP"] : []),
          `${enabled ? "On" : "Off"} for ${agent}`,
        ].join(" · ");
        return (
          <div id={sid(`plugins-item-${key}`)} key={info.id}>
            <div
              id={sid(`plugins-row-${key}`)}
              className={cn("group flex items-center gap-1.5 py-0.5 pr-2 pl-3 hover:bg-zinc-900/70", showDescriptions ? "min-h-(--skills-row-height)" : "min-h-[calc(var(--skills-row-height)-1.33rem)]")}
            >
              <button
                id={sid(`plugins-expand-${key}`)}
                type="button"
                aria-expanded={open}
                aria-label={`${open ? "Hide" : "Show"} skills in ${info.id}`}
                title={selected.length ? `${open ? "Hide" : "Show"} skill commands` : "No skills selected"}
                disabled={!selected.length}
                onClick={() => toggle(info.id)}
                className="flex size-4 shrink-0 items-center justify-center rounded text-zinc-500 hover:text-zinc-200 focus-visible:outline-sky-500 disabled:opacity-0"
              >
                <ChevronRight id={sid(`plugins-expand-icon-${key}`)} size={13} className={cn(open && "rotate-90")} />
              </button>
              <button
                id={sid(`plugins-toggle-${key}`)}
                type="button"
                role="checkbox"
                aria-checked={item.config.enabled}
                aria-label={`Enable ${info.id} by default`}
                title={item.config.enabled ? "Enabled by default. Overrides may still turn it off." : "Off by default. Check to enable for every project and agent."}
                disabled={!!busy}
                onClick={() => setEnabled(item)}
                className={cn(
                  "flex size-3.5 shrink-0 items-center justify-center rounded border focus-visible:outline-sky-500 disabled:opacity-40",
                  item.config.enabled ? "border-sky-500 bg-sky-600 text-white" : "border-zinc-600 text-transparent hover:border-zinc-400",
                )}
              >
                <Check id={sid(`plugins-toggle-icon-${key}`)} size={10} strokeWidth={3} />
              </button>
              <Puzzle id={sid(`plugins-icon-${key}`)} size={14} className="shrink-0 text-zinc-400" />
              <button
                id={sid(pluginRowId(info.id))}
                type="button"
                title={`Configure ${info.id}`}
                onClick={() => onOpen(info)}
                className="min-w-0 flex-1 cursor-pointer rounded text-left focus-visible:outline-1 focus-visible:outline-sky-500"
              >
                <span id={sid(`plugins-heading-${key}`)} className="flex items-center gap-1.5">
                  <span id={sid(`plugins-name-${key}`)} className={cn("truncate text-(length:--skills-header-size) leading-[1.4]", enabled ? "text-zinc-200" : "text-zinc-500")}>{info.id}</span>
                </span>
                {showDescriptions && <span id={sid(`plugins-detail-${key}`)} className="block truncate text-(length:--skills-description-size) leading-[1.4] text-zinc-500">{detail}</span>}
              </button>
            </div>
            {open && (
              <div id={sid(`plugins-skills-${key}`)} className="ml-5 border-l border-zinc-800 py-0.5 pl-3">
                {skills.map((path) => (
                  <p id={sid(`plugins-skill-${key}-${encodeURIComponent(path)}`)} key={path} title={path} className="py-0.5 pr-2 text-xs break-all text-zinc-400 select-text">/{info.id}:{pluginSkillLabel(info.id, path)}</p>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** Progress and errors for the shared plugin queue. Loading is shown by the refresh icon. */
export function PluginStatus({ sid }: { sid: (id: string) => string }) {
  const busy = usePlugins((state) => state.busy);
  const error = usePlugins((state) => state.error);
  return (
    <>
      {busy && busy !== "Loading" && (
        <p id={sid("plugins-progress")} role="status" className="flex items-center gap-2 px-3 py-1 text-xs text-sky-300">
          {busy}…
          {busy === "Installing" && <button id={sid("plugins-cancel-download")} type="button" className="rounded bg-zinc-800 px-2 py-1 text-zinc-200 hover:bg-zinc-700" onClick={() => void pluginCancel()}>Cancel installation</button>}
        </p>
      )}
      {error && <p id={sid("plugins-error")} role="alert" className="px-3 py-1 text-xs break-words text-red-300 select-text">{error}</p>}
    </>
  );
}
