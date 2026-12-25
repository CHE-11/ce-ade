import { worktreeNameLog } from "../../../lib/completion-log";
import { useSettings } from "../../../lib/stores/settings";
import { ExchangeLog } from "./ExchangeLog";

export function WorktreeLogPanelView({ scope }: { scope: string }) {
  const entries = worktreeNameLog.useEntries();
  const model = useSettings(state => state.agents.worktreeNameModel);
  return <ExchangeLog scope={scope} kind="worktree" entries={entries} issue={!model}
    status={model ? `${model} · All projects · This session` : "Choose a worktree naming model in AI Agent settings."}
    empty="No name requests yet. Send a chat with an AI-named worktree to see the request and response."
    onClear={() => worktreeNameLog.clear("")} />;
}
