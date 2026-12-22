import type { AiChatModel } from "../../../../../types/git";
import { gatewayFast, gatewayFastBase } from "@/lib/fast-mode";
import { FastToggle } from "../../FastToggle";

export function ChatModeFastToggle({ id, model, models, active, onChange }: {
  id: string;
  model: string;
  models: readonly AiChatModel[];
  active: boolean;
  onChange: (enabled: boolean, base?: string) => void;
}) {
  const base = gatewayFastBase(model, models);
  const mode = gatewayFast(model, models);
  if (!base && !mode) return null;
  return <FastToggle id={id} active={!!base || active} onChange={enabled => onChange(enabled, base)}
    label={mode === "priority" ? "Fast (priority processing)" : "Fast"} />;
}
