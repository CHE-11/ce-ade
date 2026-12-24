import { focusLog } from "../../../lib/completion-log";
import { useSettings } from "../../../lib/stores/settings";
import { ExchangeLog } from "./ExchangeLog";
import { useProjectsTreeView } from "../ProjectsPanel/useProjectsTreeView";

export function FocusLogPanelView({ scope }: { scope: string }) {
  const entries = focusLog.useEntries();
  const { focusModel } = useProjectsTreeView();
  const model = useSettings(state => focusModel || state.aiChat.models.vercel || state.editor.completionModel);
  const status = model ? `${model} · All projects · This session` : "Local ranking only. Choose a model in Projects Focus.";
  return <ExchangeLog scope={scope} kind="focus" entries={entries} status={status} issue={!model}
    empty="No Focus requests yet. Expand Focus in Projects while a chat or terminal needs attention."
    onClear={() => focusLog.clear("")} />;
}
