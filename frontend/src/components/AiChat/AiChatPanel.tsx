import { History, MessageSquarePlus } from "lucide-react";
import { useEffect } from "react";
import { chosenAiChatModel, hiddenAiChatModels, shownAiChatModels } from "@/lib/ai-chat-models";
import { isLocalAiChat, useAiChat } from "@/lib/stores/ai-chat";
import { useSettings } from "@/lib/stores/settings";
import { useOnline } from "@/lib/use-online";
import { AiChatComposer } from "./AiChatComposer";
import { AiChatHistory } from "./AiChatHistory";
import { AiChatTranscript } from "./AiChatTranscript";

type Props = {
  project: string | null;
  visible: boolean;
  instance?: string;
  onOpenSettings: () => void;
};

export function AiChatPanel({ project, visible, instance, onOpenSettings }: Props) {
  const sid = (id: string) => (instance ? `${instance}-${id}` : id);
  const status = useAiChat((state) => state.status);
  const models = useAiChat((state) => state.models);
  const historyOpen = useAiChat((state) => state.historyOpen);
  const setHistoryOpen = useAiChat((state) => state.setHistoryOpen);
  const setProject = useAiChat((state) => state.setProject);
  const setVisible = useAiChat((state) => state.setVisible);
  const newConversation = useAiChat((state) => state.newConversation);
  const chooseModel = useAiChat((state) => state.chooseModel);
  const refresh = useAiChat((state) => state.refresh);
  const settings = useSettings((state) => state.aiChat);
  const online = useOnline();
  const offlineBlocked = !online && !isLocalAiChat(settings);
  const hidden = hiddenAiChatModels(settings);
  const shownModels = shownAiChatModels(models, hidden);
  const model = chosenAiChatModel(models, hidden, settings.models[settings.provider] || "");
  const configured = status?.keys.find((item) => item.provider === settings.provider)?.configured === true;

  useEffect(() => {
    setProject(project);
  }, [project, setProject]);

  useEffect(() => {
    setVisible(instance ?? "side", visible);
    if (visible) void refresh();
  }, [visible, refresh, setVisible]);

  return (
    <section id={sid("ai-chat-panel")} className="flex min-h-0 min-w-0 flex-1 flex-col" data-text-find="">
      <div id={sid("ai-chat-header")} className="flex h-8 shrink-0 items-center gap-1 px-3">
        <span id={sid("ai-chat-title")} className="min-w-0 flex-1 truncate text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">AI Chat</span>
        {shownModels.length > 0 ? (
          <select
            id={sid("ai-chat-model")}
            value={model}
            onChange={(event) => chooseModel(event.target.value)}
            className="max-w-36 truncate rounded border border-zinc-800 bg-zinc-950 px-1 py-0.5 text-[11px] text-zinc-300"
            title="Model"
          >
            {model && !shownModels.some((item) => item.id === model) ? <option id={sid("ai-chat-model-saved")} value={model}>{model}</option> : null}
            {shownModels.map((item) => (
              <option id={sid(`ai-chat-model-${item.id}`)} key={item.id} value={item.id}>{item.name || item.id}</option>
            ))}
          </select>
        ) : models.length > 0 ? (
          <span id={sid("ai-chat-model-none")} className="max-w-36 truncate text-[11px] text-zinc-500" title="No models are selected in AI Chat settings">
            No models shown
          </span>
        ) : (
          <input
            id={sid("ai-chat-model")}
            value={model}
            placeholder="Model id"
            spellCheck={false}
            onChange={(event) => chooseModel(event.target.value)}
            className="max-w-36 rounded border border-zinc-800 bg-zinc-950 px-1 py-0.5 text-[11px] text-zinc-300"
            title="Model"
          />
        )}
        <button id={sid("ai-chat-history-toggle")} type="button" title="History" onClick={() => setHistoryOpen(!historyOpen)} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">
          <History id={sid("ai-chat-history-toggle-icon")} size={14} />
        </button>
        <button id={sid("ai-chat-new")} type="button" title="New chat" onClick={newConversation} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">
          <MessageSquarePlus id={sid("ai-chat-new-icon")} size={14} />
        </button>
      </div>
      {!configured ? (
        <div id={sid("ai-chat-missing-key")} className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <p id={sid("ai-chat-missing-key-copy")} className="text-xs leading-5 text-zinc-500">
            Add a key for the selected gateway. AI Chat reads what you attach and answers. It does not change files.
          </p>
          <button id={sid("ai-chat-open-settings")} type="button" onClick={onOpenSettings} className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-800">
            Open AI Chat settings
          </button>
        </div>
      ) : (
        <div id={sid("ai-chat-body")} className="flex min-h-0 flex-1">
          {historyOpen ? <AiChatHistory sid={sid} /> : null}
          <div id={sid("ai-chat-main")} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <AiChatTranscript sid={sid} project={project} />
            {offlineBlocked ? (
              <p id={sid("ai-chat-offline")} role="status" className="mx-2 mb-1.5 rounded border border-amber-900/80 bg-amber-950/50 px-2.5 py-1.5 text-xs text-amber-200">
                Offline — past conversations stay readable. Connect to the internet (or use local LiteLLM) to send messages.
              </p>
            ) : null}
            <AiChatComposer sid={sid} project={project} disabled={!configured || offlineBlocked} />
          </div>
        </div>
      )}
    </section>
  );
}
