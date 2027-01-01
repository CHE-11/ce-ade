import { Pencil, Plus, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { AiChatModel, AiChatPreset, AiChatSettings } from "../../../../types/git";
import { aiChatPresetChoices, THINKING_LEVELS } from "@/lib/agent-models";
import { cn } from "@/lib/cn";
import { Button } from "../Button";
import { Dialog } from "../Dialogs/Dialog";
import { ModelCombobox } from "./ModelCombobox";
import { ThinkingCombobox } from "./ThinkingCombobox";
import { ChangedMark, useChangedClass } from "./setting-changed";

type Props = {
  value: AiChatSettings;
  models: AiChatModel[];
  ignored: (id: string) => boolean;
  configured: boolean;
  loading: boolean;
  busy: boolean;
  onChange: (settings: AiChatSettings) => void;
};

export function AiChatPresets({ value, models, ignored, configured, loading, busy, onChange }: Props) {
  const [edit, setEdit] = useState<{ index: number; draft: AiChatPreset; trigger: HTMLButtonElement } | null>(null);
  const changed = useChangedClass("ai-chat-settings-presets");
  const { presets } = value;
  const hidden = value.hiddenModels.vercel;
  const listed = useMemo(() => models.filter(model => !ignored(model.id)), [models, ignored]);
  const available = useMemo(() => listed
    .filter(model => !hidden?.includes(model.id) && !model.id.endsWith("-batch"))
    .map(model => ({ ...model, inputPerMillion: model.inputPerMillion ?? NaN, outputPerMillion: model.outputPerMillion ?? NaN })),
  [listed, hidden]);
  const draft = edit?.draft;
  const choices = draft && aiChatPresetChoices(draft, listed, hidden ?? [], configured, loading);
  const valid = !!draft?.name.trim() && !!draft.model && !choices?.problem && !busy;
  const update = (patch: Partial<AiChatPreset>) => {
    if (edit) setEdit({ ...edit, draft: { ...edit.draft, ...patch } });
  };
  const close = () => {
    setEdit(null);
    edit?.trigger.focus({ preventScroll: true });
  };

  return (
    <section id="ai-chat-settings-presets" className={cn("rounded-lg border border-zinc-800 bg-zinc-950/60 p-3", changed)}>
      <div id="ai-chat-preset-header" className="flex items-center justify-between gap-2">
        <h3 id="ai-chat-preset-heading" className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">
          <ChangedMark id="ai-chat-settings-presets" /> Presets
        </h3>
        <Button id="ai-chat-preset-add" size="xs" disabled={busy || loading || !configured || !available.length}
          onClick={event => setEdit({ index: -1, trigger: event.currentTarget,
            draft: { name: "", provider: "vercel", model: "", thinking: "" } })}>
          <Plus id="ai-chat-preset-add-icon" size={13} /> Add preset
        </Button>
      </div>
      {!presets.length && <p id="ai-chat-preset-empty" className="mt-1 text-xs text-zinc-400">
        {!configured ? "Save a Gateway key to create presets." : loading ? "Loading Gateway models…"
          : !available.length ? "Enable a Gateway model to create presets."
          : "Save a model and thinking level to use together in AI Chat."}
      </p>}
      {presets.map((preset, index) => {
        const id = "ai-chat-preset-" + index;
        const level = THINKING_LEVELS.find(item => item.id === preset.thinking)?.label ?? (preset.thinking || "Default");
        const detail = preset.model + " · " + level;
        return (
          <div id={id} key={index} className="mt-2 flex items-center gap-1 border-t border-zinc-800 pt-2">
            <div id={id + "-info"} className="min-w-0 flex-1 text-xs">
              <div id={id + "-name"} className="truncate font-medium text-zinc-200" title={preset.name}>{preset.name}</div>
              <div id={id + "-detail"} className="truncate text-zinc-400" title={detail}>{detail}</div>
            </div>
            <Button id={id + "-edit"} variant="ghost" size="xs" disabled={busy} title="Edit preset"
              aria-label={"Edit " + preset.name} onClick={event => setEdit({ index, draft: preset, trigger: event.currentTarget })}>
              <Pencil id={id + "-edit-icon"} size={13} />
            </Button>
            <Button id={id + "-remove"} variant="ghost" size="xs" disabled={busy} title="Remove preset"
              aria-label={"Remove " + preset.name} onClick={() => onChange({ ...value, presets: presets.filter((_, i) => i !== index) })}>
              <Trash2 id={id + "-remove-icon"} size={13} />
            </Button>
          </div>
        );
      })}
      {edit && draft && choices && createPortal(
        <Dialog id="ai-chat-preset-dialog" open title={edit.index === -1 ? "Add preset" : "Edit preset"}
          panelClassName="max-w-lg" onClose={close}>
          <form id="ai-chat-preset-form" className="flex flex-col gap-3 text-xs text-zinc-400" onSubmit={event => {
            event.preventDefault();
            event.stopPropagation();
            if (!valid) return;
            const next = [...presets];
            next[edit.index === -1 ? next.length : edit.index] = { ...draft, name: draft.name.trim() };
            onChange({ ...value, presets: next });
            close();
          }}>
            <div id="ai-chat-preset-name-field" className="flex flex-col gap-1">
              <label id="ai-chat-preset-name-label" htmlFor="ai-chat-preset-name">Name</label>
              <input id="ai-chat-preset-name" autoFocus required disabled={busy} value={draft.name}
                className="h-7 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-zinc-100 outline-none focus:border-sky-500"
                onChange={event => update({ name: event.target.value })} />
            </div>
            <div id="ai-chat-preset-model-field" className="flex flex-col gap-1">
              <label id="ai-chat-preset-model-label" htmlFor="ai-chat-preset-model">Model</label>
              <ModelCombobox id="ai-chat-preset-model" dense ignored={ignored} allowCustom={false} allowEmpty={false}
                value={draft.provider === "vercel" ? draft.model : ""} models={available} loading={loading} disabled={busy || !configured}
                emptyLabel="Choose a model" title="Preset model" onChange={model => {
                  if (model !== draft.model || draft.provider !== "vercel") update({ provider: "vercel", model, thinking: "" });
                }} />
            </div>
            <div id="ai-chat-preset-thinking-field" className="flex flex-col gap-1">
              <label id="ai-chat-preset-thinking-label" htmlFor="ai-chat-preset-thinking">Thinking level</label>
              <ThinkingCombobox id="ai-chat-preset-thinking" label="Thinking level" value={draft.thinking}
                disabled={busy || !draft.model} defaultLabel="Default" offered={choices.offered}
                onChange={thinking => update({ thinking })} />
            </div>
            {draft.model && choices.problem && <p id="ai-chat-preset-error" role="alert" className="text-amber-300">{choices.problem}</p>}
            <div id="ai-chat-preset-actions" className="flex justify-end gap-2">
              <Button id="ai-chat-preset-cancel" size="xs" variant="ghost" onClick={close}>Cancel</Button>
              <Button id="ai-chat-preset-save" size="xs" variant="primary" type="submit" disabled={!valid}>Save</Button>
            </div>
          </form>
        </Dialog>, document.body,
      )}
    </section>
  );
}
