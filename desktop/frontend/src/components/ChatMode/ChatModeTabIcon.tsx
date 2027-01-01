import { CircleCheck, CircleSlash, CircleX, Loader2, MessageSquare } from "lucide-react";
import { chatTabSelection } from "@/lib/ai-chat-models";
import { modelIgnore } from "@/lib/agent-models";
import { modelProviderGroup } from "@/lib/model-groups";
import type { createChatSession } from "@/lib/stores/ai-chat";
import { useSettings } from "@/lib/stores/settings";
import { AgentBrandIcon } from "../Agent/AgentBrandIcon";

type Session = ReturnType<typeof createChatSession>;
type Props = { id: string; liveId: string; savedModel?: string; session?: Session };

const marks = {
  running: { icon: Loader2, label: "Responding", color: "text-violet-300 motion-safe:animate-spin" },
  loading: { icon: Loader2, label: "Opening chat", color: "text-violet-300 motion-safe:animate-spin" },
  done: { icon: CircleCheck, label: "Done", color: "text-emerald-400" },
  cancelled: { icon: CircleSlash, label: "Stopped", color: "text-zinc-400" },
  error: { icon: CircleX, label: "Failed", color: "text-red-300" },
};

const brands = new Map([
  ["OpenAI", "codex"], ["Anthropic", "claude"], ["Google", "antigravity"], ["xAI", "grok-build"],
]);

function TabMark({ id, liveId, model, status }: { id: string; liveId?: string; model: string; status?: keyof typeof marks | null }) {
  const provider = modelProviderGroup(model);
  const brand = brands.get(provider.label);
  const mark = status && marks[status];
  const label = [provider.id === "other" ? null : provider.label, model || "Chat", mark?.label].filter(Boolean).join(" · ");
  return <span id={id} role="img" aria-label={label} title={label} className="inline-flex shrink-0 items-center gap-1">
    {brand ? <AgentBrandIcon id={id + "-provider"} agent={brand} className="size-[13px]" />
      : provider.id !== "other" ? <span id={id + "-provider"} className="w-[13px] text-center text-xs font-semibold">{provider.label[0]}</span>
      : <MessageSquare id={id + "-provider"} size={13} />}
    {mark && <mark.icon id={status === "running" && liveId ? liveId : id + "-status"}
      size={13} className={mark.color} aria-label={mark.label} />}
  </span>;
}

// Subscribe to the owning session even when its conversation pane is unmounted.
function LiveTabMark({ id, liveId, session: { useAiChat }, savedModel }: Props & { session: Session }) {
  const settings = useSettings(state => state.aiChat);
  const options = useAiChat(state => state.tabOptions);
  const previous = useAiChat(state => state.conversation?.model ?? savedModel);
  const models = useAiChat(state => state.models);
  const status = useAiChat(state => {
    if (state.phase !== "idle") return "running";
    if (state.replyOutcome) return state.replyOutcome;
    if (state.openingId) return "loading";
    if (state.error || state.conversation?.messages.at(-1)?.role === "error") return "error";
    return null;
  });
  return <TabMark id={id} liveId={liveId} status={status}
    model={chatTabSelection(settings, models, options, previous, modelIgnore(settings.modelIgnore, "vercel", models)).model} />;
}

export function ChatModeTabIcon({ id, liveId, session, savedModel }: Props) {
  const selected = useSettings(state => state.aiChat.models.vercel);
  return session ? <LiveTabMark id={id} liveId={liveId} session={session} savedModel={savedModel} />
    : <TabMark id={id} model={savedModel || selected || ""} />;
}
