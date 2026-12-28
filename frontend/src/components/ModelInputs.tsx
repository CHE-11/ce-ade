import { ImageOff } from "lucide-react";
import { modelInputs, type InputModel } from "@/lib/agent-models";

export function ModelInputs({ id, model }: { id: string; model: InputModel }) {
  const inputs = modelInputs(model);
  if (!inputs) return null;
  return (
    <p id={id} className="text-[11px] text-zinc-400">
      Accepts {inputs.length === 1 && inputs[0] === "text" ? "text only" : inputs.join(", ")}
    </p>
  );
}

export function ImageInputNotice({ id, model, history }: { id: string; model?: string; history?: boolean }) {
  if (!model) return null;
  return (
    <div id={id} role="status" className="flex items-start gap-1.5 px-2.5 pt-2 text-xs text-amber-300">
      <ImageOff id={id + "-icon"} size={14} className="mt-px shrink-0" aria-hidden="true" />
      <span id={id + "-text"} className="min-w-0 wrap-anywhere">
        Images not accepted by {model}. {history ? "This chat contains images. Start a new chat or switch models." : "Remove images or switch models."}
      </span>
    </div>
  );
}
