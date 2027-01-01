import { Brain, Boxes, Cpu, Route } from "lucide-react";
import { useEffect } from "react";
import type { Catalog, Inference, Provider, QueueAction, QueuedMessage } from "../lib/catalog";
import { Combobox } from "./Combobox";
import { QueueDrawer, visibleQueue } from "./QueueDrawer";

export function initialInference(provider: Provider): Inference {
  return { model: provider.defaultModel, thinking: null };
}

export function availableChoice(catalog: Catalog, agent: string, choice: Inference) {
  const provider = catalog.providers?.find((p) => p.id === agent);
  return (
    !!provider &&
    (!choice.model || provider.models.some((m) => m.id === choice.model)) &&
    (choice.thinking === null || !!catalog.thinkingLevels?.some((t) => t.id === choice.thinking))
  );
}

export function ChatOptions({
  catalog,
  agents,
  agent,
  refreshModels,
  choose,
  value,
  change,
  disabled,
  existing,
  queue,
  queueAgent = agent,
  queueAct,
  queueBusy = false,
  settings = true,
}: {
  catalog: Catalog;
  agents: string[];
  agent: string;
  refreshModels?: (provider: string) => Promise<void>;
  choose?: (id: string) => void;
  value?: Inference;
  change: (choice: Inference) => void;
  disabled: boolean;
  existing: boolean;
  queue?: QueuedMessage[];
  queueAgent?: string;
  queueAct?: (item: string, action: QueueAction) => void;
  queueBusy?: boolean;
  settings?: boolean;
}) {
  const provider = catalog.providers?.find((p) => p.id === agent);
  const providerId = settings && provider?.id;
  useEffect(() => {
    if (providerId) void refreshModels?.(providerId);
  }, [providerId, refreshModels]);
  const configurable = provider;
  const queued = visibleQueue(queue);
  const showSettings = settings && (!!configurable || !!choose);
  if (!showSettings && !queued.length) return null;
  const selected = value ?? (provider && initialInference(provider));
  const model = provider?.models.find((m) => m.id === selected?.model);
  const levels = catalog.thinkingLevels ?? [];
  const inherited = levels.find(
    (t) => t.id === (model ? model.defaultThinking : provider?.defaultThinking),
  );
  return (
    <div id="chat-options" className="chatOptions" role="group" aria-label="Chat settings">
      {showSettings && (
        <>
          <Combobox
            label="Provider"
            value={agent}
            disabled={disabled || !choose || agents.length < 2}
            icon={<Boxes size={15} />}
            onChange={(id) => choose?.(id)}
            options={agents.map((id) => ({
              value: id,
              label: catalog.providers?.find((p) => p.id === id)?.label ?? id,
              detail: existing && id !== agent ? "Continue this chat on send" : undefined,
            }))}
          />
          {configurable && selected && (
            <>
              <Combobox
                label="Model"
                value={selected.model}
                disabled={disabled}
                fallback="Model unavailable"
                icon={<Cpu size={15} />}
                onChange={(model) => change({ ...selected, model, thinking: null })}
                options={[
                  {
                    value: "",
                    label:
                      provider.loading && !provider.models.length ? "Loading models…" : "Provider default",
                    detail: provider.modelError ? "Refresh failed. Retry on Desktops."
                      : !provider.loading && !provider.models.length ? "No models listed by desktop" : undefined,
                  },
                  ...provider.models.map((m) => ({
                    value: m.id,
                    label: m.label,
                    detail: m.id === m.label ? undefined : m.id,
                  })),
                ]}
              />
              {!!catalog.modes?.length && (
                <Combobox
                  label="Mode"
                  value={selected.mode ?? catalog.modes[0].id}
                  disabled={disabled}
                  icon={<Route size={15} />}
                  onChange={(mode) => change({ ...selected, mode })}
                  options={catalog.modes.map((m) => ({ value: m.id, label: m.label }))}
                />
              )}
              {!!levels.length && (
                <Combobox
                  label="Thinking"
                  value={selected.thinking ?? ""}
                  disabled={disabled}
                  icon={<Brain size={15} />}
                  fallback="Unavailable"
                  onChange={(thinking) => change({ ...selected, thinking: thinking || null })}
                  options={[
                    {
                      value: "",
                      label: inherited ? inherited.label + " (default)" : "Auto",
                      detail: "Use desktop default",
                    },
                    ...levels.map((t) => ({ value: t.id, label: t.label })),
                  ]}
                />
              )}
            </>
          )}
        </>
      )}
      {queued.length > 0 && <QueueDrawer queue={queued} act={queueAct} busy={queueBusy}
        agent={queueAgent} providers={agents.map(id => ({ id, label: catalog.providers?.find(p => p.id === id)?.label ?? id }))}
        canSwitch={catalog.access.create && catalog.access.send} />}
    </div>
  );
}
