import { Plus, X } from "lucide-react";
import type { AgentModelQuote, ChatModelChoice } from "../../../../../types/git";
import { THINKING_LEVELS } from "@/lib/agent-models";
import { ModelCombobox } from "../../Settings/ModelCombobox";

type Props = {
  id: string;
  choices: ChatModelChoice[];
  models: AgentModelQuote[];
  excludedIds: readonly string[];
  ignored: (id: string) => boolean;
  loading: boolean;
  problem: string | null;
  onChange: (choices: ChatModelChoice[]) => void;
};

export function ChatModeArena({ id, choices, models, excludedIds, ignored, loading, problem, onChange }: Props) {
  function update(index: number, patch: Partial<ChatModelChoice>) {
    onChange(choices.map((item, i) => i === index ? { ...item, ...patch } : item));
  }

  function focusRow(index: number) {
    requestAnimationFrame(() => document.getElementById(`${id}-${index}-model`)?.focus());
  }

  return <section id={id} aria-label="Arena models" className="@container mx-2 mb-1 border-t border-zinc-800 py-1.5">
    <div id={id + "-heading"} className="flex items-center justify-between gap-2 pb-1 text-[11px] text-zinc-400">
      <span id={id + "-hint"}>Each row sends the prompt and attachments to a new Ask tab.</span>
      <button id={id + "-add"} type="button"
        className="inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-zinc-200 hover:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-sky-400"
        onClick={() => {
          onChange([...choices, { model: "", thinking: "" }]);
          focusRow(choices.length);
        }}>
        <Plus id={id + "-add-icon"} size={13} /> Add model
      </button>
    </div>
    <div id={id + "-rows"} className="max-h-[min(12rem,28vh)] space-y-1 overflow-y-auto">
      {choices.map(({ model, thinking }, index) => {
        const row = `${id}-${index}`;
        return <div id={row} key={row} className="flex min-w-0 items-center gap-1.5">
          <ModelCombobox id={row + "-model"} value={model} models={models} excludedIds={excludedIds} ignored={ignored} loading={loading}
            disabled={false} dense title={model || "Choose a model"} emptyLabel="Choose a model"
            className="min-w-0 flex-1 @max-md:[&_[id$='-price']]:hidden"
            onChange={value => update(index, { model: value })} />
          <select id={row + "-thinking"} aria-label={`Thinking level for ${model || "model " + (index + 1)}`}
            title="Thinking level" value={thinking} onChange={event => update(index, { thinking: event.target.value })}
            className="h-7 w-24 shrink-0 rounded-md border border-zinc-700 bg-zinc-950 px-1.5 text-xs text-zinc-200 outline-none focus:border-sky-500">
            <option id={row + "-default"} value="">Default</option>
            {THINKING_LEVELS.map(level => <option id={row + "-" + level.id} key={level.id} value={level.id}>{level.label}</option>)}
          </select>
          {choices.length > 2 && <button id={row + "-remove"} type="button" title="Remove model"
            aria-label={`Remove model ${index + 1}`} className="grid size-6 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 focus-visible:ring-2 focus-visible:ring-sky-400"
            onClick={() => {
              onChange(choices.filter((_, i) => i !== index));
              focusRow(Math.min(index, choices.length - 2));
            }}>
            <X id={row + "-remove-icon"} size={13} />
          </button>}
        </div>;
      })}
    </div>
    {problem && <p id={id + "-problem"} role="status" className="pt-1 text-[11px] text-zinc-400">{problem}</p>}
  </section>;
}
