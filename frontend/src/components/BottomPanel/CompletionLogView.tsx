import { useEffect, useState } from "react";
import { aiChatStatus } from "../../lib/chat-client";
import { clearCompletionLog, useCompletionLog } from "../../lib/completion-log";
import { projectKey } from "../../lib/paths";
import { useSettings } from "../../lib/stores/settings";
import { ExchangeLog } from "./ExchangeLog";

export function CompletionLogView({ project }: { project: string | null }) {
  const root = projectKey(project ?? "");
  const editor = useSettings(state => state.editor);
  const entries = useCompletionLog().filter(entry => entry.root === root);
  const [missingKey, setMissingKey] = useState(false);
  useEffect(() => {
    let active = true;
    void aiChatStatus().then(({ keys }) => {
      if (active) setMissingKey(!keys.some(key => key.provider === "vercel" && key.configured));
    }).catch(() => {});
    return () => { active = false; };
  }, [editor]);
  const issue = !root ? "Select a project." :
    !editor.completionProjects.includes(root) ? "Disabled for this project. Enable inline AI completion in Settings → Editor." :
    missingKey ? "Add a Vercel AI Gateway key in Settings → AI Chat." :
    !editor.completionModel ? "Select a completion model in Settings → Editor." : "";
  const status = issue || `${editor.completionModel} · ${editor.completionDelay} ms delay · ${editor.completionMultiline ? "Multiline" : "Single line"} · ${editor.completionTokens} tokens`;
  return <ExchangeLog kind="completion" entries={entries} status={status} issue={Boolean(issue)}
    empty={"Type for suggestions or press Alt+\\ to request a broader edit. Tab jumps to a distant edit or accepts a nearby one. Escape dismisses it."} onClear={() => clearCompletionLog(root)} />;
}
