import { useEffect, useMemo, useState } from "react";
import { modelIgnore } from "@/lib/agent-models";
import { aiChatStatus } from "@/lib/chat-client";
import { listGatewayModels } from "@/lib/ai-chat-gateway";
import { hiddenAiChatModels, shownAiChatModels } from "@/lib/ai-chat-models";
import { useSettings } from "@/lib/stores/settings";
import { ModelCombobox } from "./ModelCombobox";
import type { AgentModelQuote } from "../../../../types/git";

type Props = {
  id: string;
  value: string;
  disabled: boolean;
  onChange: (model: string) => void;
  dense?: boolean;
  emptyLabel?: string;
};

export function CompletionModelSelector({ id, value, disabled, onChange, dense, emptyLabel }: Props) {
  const settings = useSettings(state => state.aiChat);
  const hidden = hiddenAiChatModels(settings, "vercel");
  const [models, setModels] = useState<AgentModelQuote[]>([]);
  const [status, setStatus] = useState<"loading" | "missing" | "ready" | "error">("loading");
  useEffect(() => {
    let disposed = false;
    async function load() {
      const { keys } = await aiChatStatus();
      if (disposed) return;
      if (!keys.some(key => key.provider === "vercel" && key.configured)) return setStatus("missing");
      const rows = await listGatewayModels();
      if (disposed) return;
      setModels(rows.map(row => ({ inputPerMillion: NaN, outputPerMillion: NaN, ...row })));
      setStatus("ready");
    }
    void load().catch(() => { if (!disposed) setStatus("error"); });
    return () => { disposed = true; };
  }, []);
  const ignored = useMemo(() => modelIgnore(settings.modelIgnore, "vercel", models), [settings.modelIgnore, models]);
  const hint = status === "missing" ? "Add a Vercel AI Gateway key in AI Chat settings." :
    status === "error" ? "Unable to load models. Check the gateway connection or enter a model ID." :
    ignored(value) ? "Excluded by Model Ignore in AI Chat settings. Choose another model." :
    hidden.includes(value) ? "This saved model is disabled in Gateway pickers. Choose another model or enable it in AI Chat settings." :
    dense ? "" : !value ? "Select a model to start receiving suggestions." : "AI Chat and agent model choices are independent.";

  return (
    <>
      <ModelCombobox id={id} value={value} models={shownAiChatModels(models, hidden, ignored)} excludedIds={hidden} ignored={ignored} loading={status === "loading"}
        disabled={disabled || status === "missing"} emptyLabel={emptyLabel ?? "Choose a completion model"} className="w-full"
        dense={dense} onChange={onChange} />
      {hint && <p id={dense ? id + "-hint" : "completion-hint"} className="mt-1 text-xs text-zinc-400">{hint}</p>}
    </>
  );
}
