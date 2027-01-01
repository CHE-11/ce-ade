import { Pencil, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import type { AgentPreset } from "../../../../types/git";
import { isThinkingLevel, presetChoices, THINKING_LEVELS } from "../../lib/agent-models";
import { visibleModes } from "../../lib/agent-modes";
import { WorkModePicker } from "../Agent/WorkModePicker";
import { useAgentCatalog } from "../../lib/stores/agent-catalog";
import { Button } from "../Button";
import { Dialog } from "../Dialogs/Dialog";
import { thinkingLevelColor } from "../ThinkingLevelIcon";
import { AgentCombobox, AgentMark } from "./AgentCombobox";
import { ModelCombobox } from "./ModelCombobox";
import { ThinkingCombobox } from "./ThinkingCombobox";
import type { AgentSettingsDraft } from "./agent-settings-shared";

type Props = {
  value: AgentSettingsDraft;
  providers: readonly string[];
  labelFor: (provider: string) => string;
  busy: boolean;
  onChange: (patch: Partial<AgentSettingsDraft>) => void;
};

export function AgentPresets({ value, providers, labelFor, busy, onChange }: Props) {
  const [edit, setEdit] = useState<{ index: number; preset: AgentPreset; trigger: HTMLButtonElement } | null>(null);
  const catalog = useAgentCatalog(state => state.catalog);
  const advertised = useAgentCatalog(state => state.advertised);
  const loading = useAgentCatalog(state => state.modelsLoading || state.probing.includes(edit?.preset.provider ?? ""));
  const { presets, defaultAgent } = value;
  const modes = useMemo(() => visibleModes(value.workModes), [value.workModes]);
  const draft = edit?.preset;
  const choices = useMemo(() => draft && presetChoices(draft, value, catalog, advertised), [draft, value, catalog, advertised]);
  const problem = draft && !providers.includes(draft.provider) ? "Choose an enabled harness."
    : draft?.mode && !modes.some(mode => mode.id === draft.mode) ? "Choose an available mode or keep the current mode."
    : draft?.model && choices?.problem;
  const valid = !!draft?.name.trim() && !!draft.model && !problem && !busy;
  const add = (trigger: HTMLButtonElement) => {
    const provider = providers.includes(defaultAgent) ? defaultAgent : providers[0];
    setEdit({ trigger, index: -1, preset: { name: "", provider, model: "", thinking: null } });
  };
  const close = () => {
    setEdit(null);
    edit?.trigger.focus({ preventScroll: true });
  };
  const update = (patch: Partial<AgentPreset>) => {
    if (edit) setEdit({ ...edit, preset: { ...edit.preset, ...patch } });
  };

  return (
    <section id="agent-settings-presets" className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
      <div id="agent-preset-header" className="flex items-center justify-between gap-2">
        <h3 id="agent-preset-heading" className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Preset</h3>
        <Button id="agent-preset-add" size="xs" disabled={busy || !providers.length} onClick={event => add(event.currentTarget)}>
          <Plus id="agent-preset-add-icon" size={13} /> Add preset
        </Button>
      </div>
      {!presets.length && (
        <p id="agent-preset-empty" className="mt-1 text-xs text-zinc-400">
          {providers.length ? "Save a harness, model, thinking level and optional mode for chat." : "Enable a harness above to create a preset."}
        </p>
      )}
      {presets.map((preset, index) => {
        const id = "agent-preset-" + index;
        const mode = preset.mode ? modes.find(item => item.id === preset.mode)?.label ?? "Mode unavailable" : null;
        const detail = [mode, labelFor(preset.provider), preset.model].filter(Boolean).join(" · ");
        const thinking = THINKING_LEVELS.find(level => level.id === preset.thinking)?.label ?? "Default";
        return (
          <div id={id} key={index} className="mt-2 flex items-center gap-1 border-t border-zinc-800 pt-2">
            <AgentMark id={id + "-brand"} agent={preset.provider} />
            <div id={id + "-info"} className="ml-1 min-w-0 flex-1 text-xs">
              <div id={id + "-name"} className="truncate font-medium text-zinc-200" title={preset.name}>{preset.name}</div>
              <div id={id + "-detail"} className="flex items-center gap-1 text-zinc-400" title={detail + " · " + thinking}>
                <span id={id + "-model"} className="truncate">{detail}</span>
                <span id={id + "-separator"} aria-hidden="true">·</span>
                <span id={id + "-thinking"} className={thinkingLevelColor(preset.thinking)}>{thinking}</span>
              </div>
            </div>
            <Button id={id + "-edit"} variant="ghost" size="xs" disabled={busy} title="Edit preset"
              aria-label={"Edit " + preset.name} onClick={event => setEdit({ index, preset, trigger: event.currentTarget })}>
              <Pencil id={id + "-edit-icon"} size={13} />
            </Button>
            <Button id={id + "-remove"} variant="ghost" size="xs" disabled={busy} title="Remove preset"
              aria-label={"Remove " + preset.name} onClick={() => onChange({ presets: presets.filter((_, i) => i !== index) })}>
              <Trash2 id={id + "-remove-icon"} size={13} />
            </Button>
          </div>
        );
      })}
      <Dialog id="agent-preset-dialog" open={!!edit} title={edit?.index === -1 ? "Add preset" : "Edit preset"}
        panelClassName="max-w-lg" onClose={close}>
        {edit && draft && choices && (
          <form id="agent-preset-form" className="flex flex-col gap-3 text-xs text-zinc-400" onSubmit={event => {
            event.preventDefault();
            if (!valid) return;
            const next = [...presets];
            next[edit.index === -1 ? next.length : edit.index] = { ...draft, name: draft.name.trim() };
            onChange({ presets: next });
            close();
          }}>
            <div id="agent-preset-name-field" className="flex flex-col gap-1">
              <label id="agent-preset-name-label" htmlFor="agent-preset-name">Name</label>
              <input id="agent-preset-name" autoFocus required disabled={busy} value={draft.name}
                className="h-7 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-zinc-100 outline-none focus:border-sky-500"
                onChange={event => update({ name: event.target.value })} />
            </div>
            <div id="agent-preset-provider-field" className="flex flex-col gap-1">
              <label id="agent-preset-provider-label" htmlFor="agent-preset-provider">Harness</label>
              <AgentCombobox id="agent-preset-provider" label="Harness" value={choices.ignored("") ? "" : draft.provider} agents={providers}
                labelFor={labelFor} disabled={busy} onChange={provider => {
                  if (provider !== draft.provider) update({ provider, model: "", thinking: null });
                }} />
            </div>
            <div id="agent-preset-model-field" className="flex flex-col gap-1">
              <label id="agent-preset-model-label" htmlFor="agent-preset-model">Model</label>
              <ModelCombobox id="agent-preset-model" dense allowCustom={false} allowEmpty={false}
                value={draft.model} models={choices.models} ignored={choices.ignored} loading={loading} disabled={busy || !providers.includes(draft.provider)}
                emptyLabel="Choose a model" title="Preset model" onChange={model => {
                  if (model !== draft.model) update({ model, thinking: null });
                }} />
            </div>
            <div id="agent-preset-thinking-field" className="flex flex-col gap-1">
              <label id="agent-preset-thinking-label" htmlFor="agent-preset-thinking">Thinking</label>
              <ThinkingCombobox id="agent-preset-thinking" label="Thinking" value={draft.thinking ?? ""}
                disabled={busy || !draft.model} defaultLabel="Default" offered={choices.offered}
                onChange={level => update({ thinking: isThinkingLevel(level) ? level : null })} />
            </div>
            <div id="agent-preset-mode-field" className="flex flex-col gap-1">
              <label id="agent-preset-mode-label" htmlFor="agent-preset-mode">Mode (optional)</label>
              <WorkModePicker id="agent-preset-mode" optional value={draft.mode} disabled={busy}
                onChange={mode => update({ mode })} />
            </div>
            {problem && <p id="agent-preset-error" role="alert" className="text-amber-300">{problem}</p>}
            <div id="agent-preset-actions" className="flex justify-end gap-2">
              <Button id="agent-preset-cancel" size="xs" variant="ghost" onClick={close}>Cancel</Button>
              <Button id="agent-preset-save" size="xs" variant="primary" type="submit" disabled={!valid}>Save</Button>
            </div>
          </form>
        )}
      </Dialog>
    </section>
  );
}
