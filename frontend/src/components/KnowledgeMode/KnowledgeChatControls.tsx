import { Check, Eye, PencilLine, Sparkles } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import type { ThinkingMode } from "../../../../types/git";
import { THINKING_LEVELS, thinkingAllowed } from "@/lib/agent-models";
import { cn } from "@/lib/cn";
import { domId } from "@/lib/tree";
import { AgentBrandIcon, hasAgentBrand } from "../Agent/AgentBrandIcon";
import type { useAgentComposerModels } from "../Agent/useAgentComposerModels";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { ModelCombobox } from "../Settings/ModelCombobox";
import { ThinkingLevelIcon, thinkingLevelColor } from "../ThinkingLevelIcon";

const modes = [
  { value: "read-project-strict", label: "Read", icon: Eye, color: "text-sky-300", hint: "Read notes without editing them" },
  { value: "edit-project-ask", label: "Edit", icon: PencilLine, color: "text-violet-300", hint: "Allow edits to notes in this vault" },
] as const;

export type KnowledgeAccess = typeof modes[number]["value"];

type Choice<T> = {
  value: T;
  label: string;
  icon: (id: string) => ReactNode;
  color?: string;
  hint?: string;
  buttonLabel?: string;
  disabled?: boolean;
};

function Picker<T extends string | null>({ id, label, value, options, onChange, disabled, iconOnly }: {
  id: string;
  label: string;
  value: T;
  options: Choice<T>[];
  onChange: (value: T) => void;
  disabled: boolean;
  iconOnly?: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const selected = options.find(option => option.value === value) ?? options[0];
  function close() {
    setAnchor(null);
    button.current?.focus({ preventScroll: true });
    return true;
  }
  const name = label + ", " + (selected.buttonLabel ?? selected.label);
  return (
    <>
      <button id={id} ref={button} type="button" disabled={disabled}
        aria-label={name} title={selected.hint ?? name} aria-haspopup="menu" aria-expanded={!!anchor}
        className={cn("inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded text-[11px] hover:bg-zinc-800 aria-expanded:bg-zinc-800 focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50",
          iconOnly ? "w-6" : "px-1.5", selected.color ?? "text-zinc-300")}
        onClick={event => setAnchor(event.currentTarget.getBoundingClientRect())}
        onKeyDown={event => {
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            setAnchor(event.currentTarget.getBoundingClientRect());
          }
        }}>
        {selected.icon(id + "-icon")}
        {!iconOnly && <span id={id + "-label"}>{selected.buttonLabel ?? selected.label}</span>}
      </button>
      {anchor && !disabled && (
        <ContextMenu id={id + "-menu"} label={label} x={anchor.left} y={anchor.top} anchorRight={anchor.right} above
          onClose={() => setAnchor(null)} onEscape={close}>
          {options.map(option => {
            const item = domId(id, option.value ?? "default");
            return (
              <ContextMenuItem id={item} key={item} label={option.label} icon={option.icon(item + "-glyph")}
                labelClassName={option.color} disabled={option.disabled} title={option.hint}
                trailing={option.value === value ? <Check id={item + "-check"} className="size-3.5 text-zinc-300" /> : null}
                onClick={() => {
                  close();
                  if (option.value !== value) onChange(option.value);
                }} />
            );
          })}
        </ContextMenu>
      )}
    </>
  );
}

export function KnowledgeChatControls({ agents, labelOf, agent, model, catalog, modelsLoading, offered, saved, override, access, running,
  onAgent, onModel, onThinking, onAccess }: Pick<ReturnType<typeof useAgentComposerModels>, "catalog" | "modelsLoading"> & {
  agents: string[];
  labelOf: (agent: string) => string;
  agent: string;
  model: string;
  offered: ThinkingMode[] | null;
  saved: ThinkingMode | null;
  override: ThinkingMode | null;
  access: KnowledgeAccess;
  running: boolean;
  onAgent: (agent: string) => void;
  onModel: (model: string) => void;
  onThinking: (level: ThinkingMode | null) => void;
  onAccess: (access: KnowledgeAccess) => void;
}) {
  const savedLabel = THINKING_LEVELS.find(level => level.id === saved)?.label;
  return (
    <div id="knowledge-chat-controls" key={running ? "running" : "idle"} className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
      <Picker id="knowledge-chat-provider" label="Provider" value={agent} disabled={running || !agents.length}
        iconOnly onChange={onAgent} options={(agents.length ? agents : [agent]).map(value => ({
          value, label: labelOf(value),
          icon: id => hasAgentBrand(value) ? <AgentBrandIcon id={id} agent={value} /> : <Sparkles id={id} size={14} className="text-violet-300" />,
        }))} />
      <div id="knowledge-chat-model" className="min-w-20 max-w-40 basis-20 grow [&_button]:max-w-full [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-sky-400">
        <ModelCombobox id="knowledge-chat-model-picker" value={model} models={catalog} loading={modelsLoading}
          disabled={running} compact title={model || "Default model"} emptyLabel="Default model" onChange={onModel} />
      </div>
      <Picker<ThinkingMode | null> id="knowledge-chat-thinking" label="Thinking level" value={override}
        disabled={running} onChange={onThinking} options={[
          { value: null, buttonLabel: savedLabel, label: savedLabel ? "Default (" + savedLabel + ")" : "Default",
            icon: id => <ThinkingLevelIcon id={id} level={saved} size={14} />, color: thinkingLevelColor(saved) },
          ...THINKING_LEVELS.map(({ id: value, label }) => {
            const disabled = !thinkingAllowed(offered, value);
            return { value, label, disabled, color: thinkingLevelColor(value),
              icon: (id: string) => <ThinkingLevelIcon id={id} level={value} size={14} />,
              hint: disabled ? label + " is unavailable for this model" : label + " thinking for this chat" };
          }),
        ]} />
      <Picker id="knowledge-chat-access" label="Mode" value={access} disabled={running} onChange={onAccess}
        options={modes.map(({ icon: Icon, ...mode }) => ({ ...mode, icon: id => <Icon id={id} size={14} /> }))} />
    </div>
  );
}
