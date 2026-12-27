import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CompletionModelSelector } from "../Settings/CompletionModelSelector";
import { ThinkingSelect } from "../Settings/agent-settings-shared";
import { Dialog } from "../Dialogs/Dialog";
import { Button } from "../Button";
import { AgentMarkdown } from "./AgentMarkdown";
import {
  APPROVAL_ASK_INSTRUCTIONS,
  approvalAskPrompt,
  approvalCommand,
  approvalReviewError,
  collectApprovalScripts,
  type ApprovalAskScript,
} from "../../lib/approval-ask";
import { generateApprovalReview } from "../../lib/ai-chat-gateway";
import { useSettings } from "../../lib/stores/settings";
import type { AgentPermissionRequest } from "../../lib/stores/agents";

type Props = {
  id: string;
  open: boolean;
  project: string;
  request: AgentPermissionRequest;
  question: string;
  onClose: () => void;
  onError?: (message: string) => void;
};

export function AgentApprovalAsk({ id, open, project, request, question, onClose, onError }: Props) {
  const savedModel = useSettings((state) => state.agents.approvalAskModel ?? "");
  const savedThinking = useSettings((state) => state.agents.approvalAskThinking ?? "");
  const [model, setModel] = useState(savedModel);
  const [thinking, setThinking] = useState<string>(savedThinking);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [scripts, setScripts] = useState<ApprovalAskScript[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const command = approvalCommand(request);

  useEffect(() => {
    if (!open) return;
    setModel(savedModel);
    setThinking(savedThinking);
    setReply("");
    setError("");
    setScripts([]);
    setStatus("");
  }, [open, request.requestId, savedModel, savedThinking]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const ask = async () => {
    if (!model.trim()) {
      setError("Choose a model, or set a default in Agent settings.");
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError("");
    setReply("");
    setStatus("Collecting the command and any scripts it calls…");
    try {
      const found = await collectApprovalScripts(command.command, command.cwd, project, command.full);
      if (controller.signal.aborted) return;
      setScripts(found);
      setStatus("Asking the model if this is safe to run…");
      const prompt = approvalAskPrompt({
        command: command.command,
        cwd: command.cwd,
        full: command.full,
        question,
        scripts: found,
      });
      const text = await generateApprovalReview(model, thinking, prompt, APPROVAL_ASK_INSTRUCTIONS, controller.signal);
      if (controller.signal.aborted) return;
      setReply(text);
      setStatus("");
    } catch (caught) {
      if (controller.signal.aborted) return;
      const message = approvalReviewError(caught);
      setError(message);
      onError?.(message);
      setStatus("");
    } finally {
      if (abortRef.current === controller) setBusy(false);
    }
  };

  const close = () => {
    abortRef.current?.abort();
    onClose();
  };

  return (
    <Dialog id={id} title="Ask AI if this is safe" open={open} onClose={close} panelClassName="max-w-3xl">
      <div id={`${id}-form`} className="flex flex-col gap-3 text-sm text-zinc-200">
        <p id={`${id}-hint`} className="text-xs text-zinc-400">
          Sends the full command, request, and any local scripts it calls to the selected model. The command is not run.
        </p>
        <pre id={`${id}-command`} className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-200">
          {command.command || request.prompt || "The agent did not provide command details."}
        </pre>
        <div id={`${id}-model-row`} className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-2">
          <div id={`${id}-model-field`} className="min-w-0">
            <label id={`${id}-model-label`} htmlFor={`${id}-model`} className="mb-1 block text-xs text-zinc-400">Model</label>
            <CompletionModelSelector id={`${id}-model`} dense disabled={busy} emptyLabel="Choose a model" value={model} onChange={setModel} />
          </div>
          <div id={`${id}-thinking-field`} className="min-w-0">
            <label id={`${id}-thinking-label`} htmlFor={`${id}-thinking`} className="mb-1 block text-xs text-zinc-400">Thinking</label>
            <ThinkingSelect id={`${id}-thinking`} label="Thinking" value={thinking} disabled={busy} defaultLabel="Model default" className="w-full" onChange={setThinking} />
          </div>
        </div>
        <div id={`${id}-actions`} className="flex flex-wrap gap-2">
          <Button id={`${id}-send`} size="sm" variant="primary" disabled={busy} onClick={() => void ask()}>
            <Sparkles id={`${id}-send-icon`} size={13} />
            {busy ? "Asking…" : reply ? "Ask again" : "Ask AI"}
          </Button>
          <Button id={`${id}-close`} size="sm" variant="ghost" onClick={close}>Close</Button>
        </div>
        {status ? <p id={`${id}-status`} role="status" className="text-xs text-zinc-400">{status}</p> : null}
        {error ? <p id={`${id}-error`} role="alert" className="text-xs text-amber-200">{error}</p> : null}
        {scripts.length ? (
          <ul id={`${id}-scripts`} className="list-disc space-y-1 pl-4 text-[11px] text-zinc-400">
            {scripts.map((script, index) => (
              <li id={`${id}-script-${index}`} key={script.path}>
                {script.path}{script.note ? ` — ${script.note}` : ""}
              </li>
            ))}
          </ul>
        ) : null}
        {reply ? <AgentMarkdown id={`${id}-reply`} source={reply} project={project} /> : null}
      </div>
    </Dialog>
  );
}
