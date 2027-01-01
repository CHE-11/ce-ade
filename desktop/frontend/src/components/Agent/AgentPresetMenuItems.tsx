import { Bookmark, Pencil } from "lucide-react";
import { Fragment } from "react";
import type { AgentPreset } from "../../../../types/git";
import { presetChoices, THINKING_LEVELS } from "../../lib/agent-models";
import { visibleModes } from "../../lib/agent-modes";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { useSettings } from "../../lib/stores/settings";
import { ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { thinkingLevelColor } from "../ThinkingLevelIcon";
import { AgentBrandIcon, hasAgentBrand } from "./AgentBrandIcon";
import { useChatProviders } from "./useChatProviders";

type Props = {
  sid: (id: string) => string;
  onPick: (preset: AgentPreset) => void;
  onSettings: () => void;
  /** Checks a preset against another computer instead of this one. */
  problemOf?: (preset: AgentPreset) => string | null;
};

export function AgentPresetMenuItems({ sid, onPick, onSettings, problemOf }: Props) {
  const settings = useSettings(state => state.agents);
  const catalog = useAgentCatalog(state => state.catalog);
  const advertised = useAgentCatalog(state => state.advertised);
  const { agents, labelOf } = useChatProviders();
  const modes = visibleModes(settings.workModes);

  return (
    <>
      {settings.presets.map((preset, index) => {
        const choices = presetChoices(preset, settings, catalog, advertised);
        if (choices.ignored(preset.model)) return null;
        const id = sid("agent-preset-item-" + index);
        const mode = modes.find(item => item.id === preset.mode);
        const problem = problemOf ? problemOf(preset) : !agents.includes(preset.provider) ? "Provider disabled or unavailable. Choose another provider."
          : preset.mode && !mode ? "Mode unavailable. Edit this preset to choose another mode."
          : choices.problem;
        const thinking = THINKING_LEVELS.find(level => level.id === preset.thinking)?.label ?? "Default";
        const detail = [labelOf(preset.provider), preset.model, thinking, mode?.label ?? preset.mode].filter(Boolean).join(" · ");
        return (
          <Fragment key={index}>
            <ContextMenuItem id={id} label={preset.name} disabled={!!problem}
              icon={hasAgentBrand(preset.provider)
                ? <AgentBrandIcon id={id + "-brand"} agent={preset.provider} />
                : <Bookmark id={id + "-bookmark"} />}
              trailing={<span id={id + "-options"} className="flex shrink-0 items-center gap-2 text-[11px]">
                {mode && <span id={id + "-mode"} className="max-w-24 truncate text-zinc-400">{mode.label}</span>}
                <span id={id + "-thinking"} className={thinkingLevelColor(preset.thinking)}>{thinking}</span>
              </span>}
              title={[preset.name, detail, problem].filter(Boolean).join(" · ")}
              onClick={() => { if (!problem) onPick(preset); }} />
            {problem && (
              <p id={id + "-error"} className="whitespace-normal pb-1.5 pl-7 pr-2 text-[11px] leading-4 text-amber-300">
                {problem}
              </p>
            )}
          </Fragment>
        );
      })}
      {settings.presets.length > 0 && <ContextMenuSeparator id={sid("agent-preset-separator")} />}
      <ContextMenuItem id={sid("agent-preset-settings")} icon={<Pencil id={sid("agent-preset-settings-pencil")} />}
        label={settings.presets.length ? "Manage presets…" : "Add a preset…"} onClick={onSettings} />
    </>
  );
}
