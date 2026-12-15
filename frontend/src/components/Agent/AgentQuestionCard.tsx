import { Check, ChevronLeft, ChevronRight, Loader2, MessageCircleQuestion } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { AgentQuestionAnswer, AgentQuestionItem, AgentQuestionRequest } from "../../../../types/agents";
import { cn } from "../../lib/cn";
import { Button } from "../Button";

type DraftAnswer = {
  selected: string[];
  otherActive: boolean;
  otherText: string;
};

type Props = {
  scope?: string;
  request: AgentQuestionRequest;
  submitting: boolean;
  onSubmit: (answers: AgentQuestionAnswer[], note?: string) => void;
  onSkip: () => void;
};

function emptyDraft(item: AgentQuestionItem): DraftAnswer {
  return {
    selected: [],
    otherActive: item.options.length === 0,
    otherText: "",
  };
}

function isQuestionAnswered(item: AgentQuestionItem, draft: DraftAnswer | undefined): boolean {
  if (!draft) return false;
  if (item.options.length === 0) return draft.otherText.trim().length > 0;
  return draft.selected.length > 0 || (draft.otherActive && draft.otherText.trim().length > 0);
}

export function AgentQuestionCard({ scope = "", request, submitting, onSubmit, onSkip }: Props) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const questions = request.questions;
  const [step, setStep] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, DraftAnswer>>(() =>
    Object.fromEntries(questions.map((item) => [item.id, emptyDraft(item)])),
  );
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const otherInputRef = useRef<HTMLInputElement>(null);

  const safeStep = Math.min(step, Math.max(0, questions.length - 1));
  const current = questions[safeStep];
  const draft = current ? (drafts[current.id] ?? emptyDraft(current)) : null;

  useEffect(() => {
    if (draft?.otherActive) {
      otherInputRef.current?.focus();
    }
  }, [safeStep, draft?.otherActive]);

  if (!current || !draft) return null;

  const allAnswered = questions.every((item) => isQuestionAnswered(item, drafts[item.id]));
  const totalOptions = current.options.length;
  const heading = request.title?.trim() || (questions.length === 1 ? "Clarifying question" : "Clarifying questions");

  const updateDraft = (questionId: string, updater: (prev: DraftAnswer) => DraftAnswer) => {
    setDrafts((prev) => {
      const base = prev[questionId] ?? emptyDraft(current);
      return { ...prev, [questionId]: updater(base) };
    });
  };

  const toggleOption = (label: string) => {
    updateDraft(current.id, (prev) => {
      if (!current.multiSelect) {
        return { ...prev, selected: [label], otherActive: false };
      }
      const exists = prev.selected.includes(label);
      return {
        ...prev,
        selected: exists ? prev.selected.filter((value) => value !== label) : [...prev.selected, label],
      };
    });
  };

  const toggleOther = () => {
    updateDraft(current.id, (prev) => {
      if (!current.multiSelect) {
        return { ...prev, selected: [], otherActive: true };
      }
      return { ...prev, otherActive: !prev.otherActive };
    });
  };

  const handleSubmit = () => {
    if (!allAnswered || submitting) return;
    const answers: AgentQuestionAnswer[] = questions.map((item) => {
      const itemDraft = drafts[item.id] ?? emptyDraft(item);
      const other = itemDraft.otherActive && itemDraft.otherText.trim() ? itemDraft.otherText.trim() : null;
      return {
        id: item.id,
        question: item.question,
        selected: itemDraft.selected,
        other,
      };
    });
    const trimmedNote = note.trim();
    onSubmit(answers, trimmedNote || undefined);
  };

  const handleCardKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (submitting || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    if (/^[1-9]$/.test(event.key)) {
      const index = Number(event.key) - 1;
      if (index < totalOptions) {
        event.preventDefault();
        toggleOption(current.options[index].label);
      } else if (index === totalOptions && totalOptions > 0) {
        event.preventDefault();
        toggleOther();
      }
    }
  };

  return (
    <div
      id={sid("agent-question-request")}
      role="group"
      aria-labelledby={sid("agent-question-title")}
      tabIndex={-1}
      onKeyDown={handleCardKeyDown}
      className="mx-3 mb-2 max-h-[55%] shrink-0 overflow-auto rounded-lg border border-sky-500/40 bg-zinc-950/95 p-3 text-xs text-zinc-200 shadow-lg outline-none"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <MessageCircleQuestion size={14} className="shrink-0 text-sky-300" />
          <p id={sid("agent-question-title")} role="status" className="truncate font-medium text-sky-200">
            {heading}
          </p>
        </div>
        <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 tabular-nums">
          {questions.length > 1 ? `${safeStep + 1} of ${questions.length}` : "Waiting for your response"}
        </span>
      </div>

      {questions.length > 1 ? (
        <div id={sid("agent-question-steps")} className="mt-2 flex flex-wrap gap-1">
          {questions.map((item, index) => {
            const answered = isQuestionAnswered(item, drafts[item.id]);
            const active = index === safeStep;
            return (
              <button
                key={item.id}
                id={sid(`agent-question-step-${index}`)}
                type="button"
                disabled={submitting}
                onClick={() => setStep(index)}
                className={cn(
                  "flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] transition-colors",
                  active
                    ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                    : answered
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15"
                      : "border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
                )}
              >
                {answered && !active ? <Check size={10} className="shrink-0" /> : null}
                <span className="tabular-nums">Q{index + 1}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="mt-2.5">
        <p id={sid("agent-question-prompt")} className="text-[12.5px] leading-snug font-medium text-zinc-100">
          {current.question}
        </p>
        {current.multiSelect && totalOptions > 0 ? (
          <p className="mt-0.5 text-[11px] text-zinc-400">Select all that apply</p>
        ) : null}
      </div>

      <div id={sid("agent-question-options")} className="mt-2 flex flex-col gap-1.5">
        {current.options.map((option, index) => {
          const picked = draft.selected.includes(option.label);
          return (
            <button
              key={`${current.id}-opt-${index}`}
              id={sid(`agent-question-option-${index}`)}
              type="button"
              disabled={submitting}
              aria-pressed={picked}
              onClick={() => toggleOption(option.label)}
              className={cn(
                "flex w-full items-start gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors",
                picked
                  ? "border-sky-500/60 bg-sky-500/15 text-zinc-100"
                  : "border-zinc-800 bg-zinc-900/80 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900",
              )}
            >
              <span
                className={cn(
                  "mt-0.5 flex size-3.5 shrink-0 items-center justify-center border text-[9px]",
                  current.multiSelect ? "rounded-[3px]" : "rounded-full",
                  picked ? "border-sky-400 bg-sky-500 text-zinc-950" : "border-zinc-600 bg-zinc-950",
                )}
              >
                {picked ? <Check size={9} strokeWidth={3} /> : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10.5px] text-zinc-500 tabular-nums">{index + 1}.</span>
                  <span className="break-words text-zinc-100">{option.label}</span>
                  {option.recommended ? (
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-medium text-emerald-300">
                      Recommended
                    </span>
                  ) : null}
                </span>
                {option.description ? (
                  <span className="mt-0.5 block text-[11px] leading-snug text-zinc-400">{option.description}</span>
                ) : null}
              </span>
            </button>
          );
        })}

        {totalOptions > 0 ? (
          <div
            className={cn(
              "flex flex-col gap-1.5 rounded-md border px-2.5 py-1.5 transition-colors",
              draft.otherActive
                ? "border-sky-500/60 bg-sky-500/10"
                : "border-zinc-800 bg-zinc-900/80 hover:border-zinc-700 hover:bg-zinc-900",
            )}
          >
            <button
              id={sid("agent-question-other-toggle")}
              type="button"
              disabled={submitting}
              aria-pressed={draft.otherActive}
              onClick={toggleOther}
              className="flex w-full items-center gap-2 text-left"
            >
              <span
                className={cn(
                  "flex size-3.5 shrink-0 items-center justify-center border",
                  current.multiSelect ? "rounded-[3px]" : "rounded-full",
                  draft.otherActive ? "border-sky-400 bg-sky-500 text-zinc-950" : "border-zinc-600 bg-zinc-950",
                )}
              >
                {draft.otherActive ? <Check size={9} strokeWidth={3} /> : null}
              </span>
              <span className="font-mono text-[10.5px] text-zinc-500 tabular-nums">{totalOptions + 1}.</span>
              <span className="text-zinc-200">Other</span>
            </button>
            {draft.otherActive ? (
              <input
                ref={otherInputRef}
                id={sid("agent-question-other-input")}
                type="text"
                disabled={submitting}
                value={draft.otherText}
                placeholder="Type your own answer…"
                onChange={(event) => {
                  const value = event.target.value;
                  updateDraft(current.id, (prev) => ({ ...prev, otherActive: true, otherText: value }));
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    if (safeStep < questions.length - 1) {
                      setStep(safeStep + 1);
                    } else if (allAnswered) {
                      handleSubmit();
                    }
                  }
                }}
                className="w-full rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
              />
            ) : null}
          </div>
        ) : (
          <input
            ref={otherInputRef}
            id={sid("agent-question-other-input")}
            type="text"
            disabled={submitting}
            value={draft.otherText}
            placeholder="Type your answer…"
            onChange={(event) => {
              const value = event.target.value;
              updateDraft(current.id, (prev) => ({ ...prev, otherActive: true, otherText: value }));
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                if (safeStep < questions.length - 1) {
                  setStep(safeStep + 1);
                } else if (allAnswered) {
                  handleSubmit();
                }
              }
            }}
            className="w-full rounded border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
          />
        )}
      </div>

      {noteOpen ? (
        <input
          id={sid("agent-question-note-input")}
          type="text"
          disabled={submitting}
          value={note}
          placeholder="Optional note for the agent…"
          onChange={(event) => setNote(event.target.value)}
          className="mt-2 w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
        />
      ) : null}

      <div id={sid("agent-question-actions")} className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-2">
        <div className="flex items-center gap-1.5">
          <Button id={sid("agent-question-skip")} size="xs" variant="ghost" disabled={submitting} onClick={onSkip}>
            Skip
          </Button>
          {!noteOpen ? (
            <button
              id={sid("agent-question-add-note")}
              type="button"
              disabled={submitting}
              onClick={() => setNoteOpen(true)}
              className="rounded px-1.5 py-0.5 text-[11px] text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300"
            >
              Add note
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          {questions.length > 1 && safeStep > 0 ? (
            <Button id={sid("agent-question-back")} size="xs" variant="ghost" disabled={submitting} onClick={() => setStep(safeStep - 1)}>
              <ChevronLeft size={12} />
              Back
            </Button>
          ) : null}
          {questions.length > 1 && safeStep < questions.length - 1 ? (
            <Button id={sid("agent-question-next")} size="xs" variant="secondary" disabled={submitting} onClick={() => setStep(safeStep + 1)}>
              Next
              <ChevronRight size={12} />
            </Button>
          ) : null}
          <Button
            id={sid("agent-question-submit")}
            size="xs"
            variant="primary"
            disabled={!allAnswered || submitting}
            onClick={handleSubmit}
          >
            {submitting ? <Loader2 size={12} className="animate-spin" /> : null}
            {questions.length > 1 ? "Submit answers" : "Submit"}
          </Button>
        </div>
      </div>
    </div>
  );
}
