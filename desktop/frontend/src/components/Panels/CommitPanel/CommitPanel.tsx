import { ChevronDown, EraserIcon, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../Button";
import { ActionConfirmDialog } from "../../Dialogs/ActionConfirmDialog";
import type { AiPrompts, LastCommit } from "../../../../../types/git";

type CommitPanelProps = {
  message: string;
  description: string;
  prompts: AiPrompts;
  selectedPrompt: number;
  dirty: boolean;
  busy: boolean;
  generating: boolean;
  openaiReady: boolean | null;
  online?: boolean;
  onChange: (message: string) => void;
  onDescription: (description: string) => void;
  onPrompt: (slot: number) => void;
  onGenerate: () => void;
  onCommit: () => void;
  headCommit: LastCommit | null;
  onAmend: () => void;
  onUncommit: () => void;
  /** Prefixes field ids when a second source-control panel is open. */
  instance?: string;
};

function fieldId(instance: string | undefined, id: string) {
  return instance ? `${instance}-${id}` : id;
}

const PROMPT_SLOTS = [1, 2, 3] as const;
const PUSHED_REASON = "This commit is already on GitHub. Changing it would need a force push.";

function splitMessage(message: string) {
  const [subject, ...rest] = message.split("\n");
  return { subject: subject.trim(), body: rest.join("\n").trim() };
}

function firstLine(message: string) {
  return message.split("\n")[0]?.trim() || "(no message)";
}

export function CommitPanel({
  message,
  description,
  prompts,
  selectedPrompt,
  dirty,
  busy,
  generating,
  openaiReady,
  online = true,
  onChange,
  onDescription,
  onPrompt,
  onGenerate,
  onCommit,
  headCommit,
  onAmend,
  onUncommit,
  instance,
}: CommitPanelProps) {
  const filledPrompts = PROMPT_SLOTS.filter((slot) => prompts[slot - 1]?.trim());
  const [draftMessage, setDraftMessage] = useState(message);
  const [draftDescription, setDraftDescription] = useState(description);
  const draftMessageRef = useRef(draftMessage);
  const draftDescriptionRef = useRef(draftDescription);
  const publishedRef = useRef({ message, description });
  const publishTimer = useRef<number | null>(null);
  draftMessageRef.current = draftMessage;
  draftDescriptionRef.current = draftDescription;
  const [collapsed, setCollapsed] = useState(false);
  const [amending, setAmending] = useState(false);
  const [prefilled, setPrefilled] = useState<{ subject: string; body: string } | null>(null);
  const [confirmUncommit, setConfirmUncommit] = useState(false);
  const [amendHash, setAmendHash] = useState(headCommit?.hash ?? null);

  if ((headCommit?.hash ?? null) !== amendHash) {
    setAmendHash(headCommit?.hash ?? null);
    setAmending(false);
    setPrefilled(null);
  }

  const amendBlocked = !headCommit ? "Make a commit first." : headCommit.pushed ? PUSHED_REASON : null;
  const locked = amending ? busy : !dirty || busy;

  useEffect(() => {
    if (message === publishedRef.current.message && description === publishedRef.current.description) return;
    publishedRef.current = { message, description };
    draftMessageRef.current = message;
    draftDescriptionRef.current = description;
    setDraftMessage(message);
    setDraftDescription(description);
  }, [message, description]);

  const publishDraft = () => {
    if (publishTimer.current !== null) {
      window.clearTimeout(publishTimer.current);
      publishTimer.current = null;
    }
    publishedRef.current = { message: draftMessageRef.current, description: draftDescriptionRef.current };
    onChange(draftMessageRef.current);
    onDescription(draftDescriptionRef.current);
  };

  const schedulePublish = () => {
    if (publishTimer.current !== null) window.clearTimeout(publishTimer.current);
    publishTimer.current = window.setTimeout(() => {
      publishTimer.current = null;
      publishedRef.current = { message: draftMessageRef.current, description: draftDescriptionRef.current };
      onChange(draftMessageRef.current);
      onDescription(draftDescriptionRef.current);
    }, 200);
  };

  useEffect(() => () => {
    if (publishTimer.current !== null) window.clearTimeout(publishTimer.current);
  }, []);

  const onClearCommit = () => {
    setDraftMessage("");
    setDraftDescription("");
    draftMessageRef.current = "";
    draftDescriptionRef.current = "";
    publishedRef.current = { message: "", description: "" };
    onChange("");
    onDescription("");
  };

  const toggleAmend = () => {
    if (amending) {
      if (prefilled && draftMessage === prefilled.subject && draftDescription === prefilled.body) {
        onClearCommit();
      }
      setAmending(false);
      setPrefilled(null);
      return;
    }
    setAmending(true);
    if (headCommit && !draftMessage.trim() && !draftDescription.trim()) {
      const split = splitMessage(headCommit.message);
      setDraftMessage(split.subject);
      setDraftDescription(split.body);
      draftMessageRef.current = split.subject;
      draftDescriptionRef.current = split.body;
      publishedRef.current = { message: split.subject, description: split.body };
      onChange(split.subject);
      onDescription(split.body);
      setPrefilled(split);
    }
  };

  return (
    <form
      id="commit-box"
      className="border-t border-zinc-800 bg-zinc-950 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (collapsed) return;
        publishDraft();
        if (amending) {
          setAmending(false);
          setPrefilled(null);
          onAmend();
        } else {
          onCommit();
        }
      }}
    >
      <div id="commit-box-header" className={`flex items-center justify-between gap-2 ${collapsed ? "" : "mb-1"}`}>
        <label id={fieldId(instance, "commit-message-label")} htmlFor={fieldId(instance, "commit-message")} className="block text-xs font-semibold tracking-wide text-zinc-500 uppercase">
          {amending ? "Last commit message" : "Commit message"}
        </label>
        <label
          id="commit-amend-row"
          className={`ml-auto flex items-center gap-1.5 text-xs ${amendBlocked ? "cursor-not-allowed text-zinc-600" : "cursor-pointer text-zinc-400 hover:text-zinc-200"}`}
          title={amendBlocked ?? "Put your changes into the last commit instead of making a new one, and edit its message"}
        >
          <input
            id="commit-amend"
            type="checkbox"
            className="size-3.5 accent-sky-500"
            checked={amending}
            disabled={busy || amendBlocked !== null}
            onChange={toggleAmend}
          />
          <span id="commit-amend-label">Add to last commit</span>
        </label>
        <button
          id="commit-box-toggle"
          type="button"
          aria-expanded={!collapsed}
          aria-controls="commit-box-body"
          title={collapsed ? "Expand commit box" : "Collapse commit box"}
          onClick={() => setCollapsed((open) => !open)}
          className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <ChevronDown
            id="commit-box-toggle-icon"
            className={`size-4 transition-transform ${collapsed ? "-rotate-90" : ""}`}
          />
        </button>
      </div>
      {collapsed ? null : (
      <div id="commit-box-body">
        <textarea
          id={fieldId(instance, "commit-message")}
          value={draftMessage}
          onChange={(event) => {
            const next = event.target.value;
            draftMessageRef.current = next;
            setDraftMessage(next);
            schedulePublish();
          }}
          onBlur={publishDraft}
          placeholder={amending ? "Message for the last commit" : dirty ? "type: summary" : "Working tree clean"}
          rows={2}
          className="w-full resize-none rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-sky-600"
        />
        <label id={fieldId(instance, "commit-description-label")} htmlFor={fieldId(instance, "commit-description")} className="mt-3 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase">
          Description
        </label>
        <textarea
          id={fieldId(instance, "commit-description")}
          value={draftDescription}
          onChange={(event) => {
            const next = event.target.value;
            draftDescriptionRef.current = next;
            setDraftDescription(next);
            schedulePublish();
          }}
          onBlur={publishDraft}
          placeholder={amending || dirty ? "What changed and why" : "Working tree clean"}
          rows={4}
          className="w-full resize-none rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-sky-600"
        />
        <p id="openai-hint" className="text-center text-xs text-zinc-500">
          {amending
            ? dirty
              ? "Your changes go into the last commit and its message is replaced. Undo puts it back."
              : "Only the last commit's message changes. Undo puts it back."
            : openaiReady === false
              ? "Choose an agent in Git settings."
              : "Edit or clear the message and description. Nothing is committed until you press Commit."}
        </p>


        <div id="commit-actions" className="mt-2 flex flex-wrap items-center justify-between gap-2">

          <div id="actions-left" className="flex items-center gap-2">
            <Button id="clear-commit" onClick={onClearCommit} disabled={locked || generating || draftMessage.trim().length === 0}>
              <EraserIcon id="clear-commit-icon" className="size-4" />
            </Button>
          </div>
          <div id="actions-right" className="flex items-center gap-2">
            {filledPrompts.length > 0 ? (
              <div id="commit-prompts" className="flex rounded-md border border-zinc-700" role="group" aria-label="Commit prompt">
                {filledPrompts.map((slot, index) => {
                  const selected = selectedPrompt === slot;
                  const prompt = prompts[slot - 1].trim();
                  const edge =
                    filledPrompts.length === 1 ? "rounded-md" : index === 0 ? "rounded-l-md" : index === filledPrompts.length - 1 ? "rounded-r-md" : "";
                  return (
                    <div id={`commit-prompt-wrap-${slot}`} key={slot} className="group relative">
                      <button
                        id={`commit-prompt-${slot}`}
                        type="button"
                        aria-pressed={selected}
                        aria-describedby={`commit-prompt-tooltip-${slot}`}
                        disabled={busy || generating}
                        onClick={() => onPrompt(slot)}
                        className={`h-8 w-8 text-sm ${edge} ${
                          selected ? "bg-violet-600 text-white" : "bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
                        } disabled:cursor-not-allowed disabled:opacity-40`}
                      >
                        {slot}
                      </button>
                      <div
                        id={`commit-prompt-tooltip-${slot}`}
                        role="tooltip"
                        className="absolute right-0 bottom-full z-30 hidden pb-2 group-hover:block group-focus-within:block"
                      >
                        <p
                          id={`commit-prompt-tooltip-body-${slot}`}
                          className="max-h-48 w-80 overflow-y-auto rounded-md border border-zinc-700 bg-zinc-950 p-2 text-left text-xs whitespace-pre-wrap text-zinc-200 shadow-xl"
                        >
                          {prompt}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            <Button id="generate-commit" onClick={onGenerate} disabled={!online || !dirty || busy || generating} title={!online ? "Generating commit messages requires an internet connection" : undefined}>
              <Sparkles id="generate-commit-icon" className="size-4" />
              <span id="generate-commit-label">{generating ? "Generating…" : "Generate"}</span>
            </Button>
            <Button id="commit-button" variant="primary" type="submit" disabled={locked || draftMessage.trim().length === 0} className="bg-emerald-600 hover:bg-emerald-500">
              <span id="commit-button-label">{amending ? "Update last commit" : "Commit"}</span>
            </Button>
          </div>
        </div>
      </div>
      )}
      <ActionConfirmDialog
        id="commit-uncommit-dialog"
        title="Undo last commit"
        copy={`“${firstLine(headCommit?.message ?? "")}” is removed from history. Its changes stay in your files as uncommitted work, so you can fix them and commit again.`}
        confirmLabel="Undo commit"
        open={confirmUncommit}
        onClose={() => setConfirmUncommit(false)}
        onConfirm={() => {
          setConfirmUncommit(false);
          onUncommit();
        }}
      />
    </form>
  );
}
