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
  /** Shown inside another card, which supplies the heading and frame. It never takes focus by itself. */
  embedded?: boolean;
  tabbable?: boolean;
};

type SavedAnswer = { step: number; drafts: Record<string, DraftAnswer>; noteOpen: boolean; note: string };

/** Unsent answers by request ID, so one started in the chat or on the Dashboard is not lost when that tab closes. */
const savedAnswers = new Map<string, SavedAnswer>();

function saveAnswer(requestId: string, answer: SavedAnswer) {
  savedAnswers.delete(requestId);
  savedAnswers.set(requestId, answer);
  if (savedAnswers.size > 50) savedAnswers.delete(savedAnswers.keys().next().value!);
}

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

export function AgentQuestionCard({ scope = "", request, submitting, onSubmit, onSkip, embedded = false, tabbable = false }: Props) {
  const sid = (id: string) => (scope ? `${scope}-${id}` : id);
  const questions = request.questions;
  const saved = savedAnswers.get(request.requestId);
  const [step, setStep] = useState(saved?.step ?? 0);
  const [drafts, setDrafts] = useState<Record<string, DraftAnswer>>(() =>
    saved?.drafts ?? Object.fromEntries(questions.map((item) => [item.id, emptyDraft(item)])),
  );
  const [noteOpen, setNoteOpen] = useState(saved?.noteOpen ?? false);
  const [note, setNote] = useState(saved?.note ?? "");
  useEffect(() => saveAnswer(request.requestId, { step, drafts, noteOpen, note }), [request.requestId, step, drafts, noteOpen, note]);
  const otherInputRef = useRef<HTMLInputElement>(null);

  const safeStep = Math.min(step, Math.max(0, questions.length - 1));
  const current = questions[safeStep];
  const draft = current ? (drafts[current.id] ?? emptyDraft(current)) : null;

  const focusKey = `${safeStep}:${draft?.otherActive === true}`;
  const focusedKey = useRef(embedded ? focusKey : "");
  useEffect(() => {
    if (focusedKey.current === focusKey) return;
    focusedKey.current = focusKey;
    if (draft?.otherActive) {
      otherInputRef.current?.focus();
    }
  }, [focusKey, draft?.otherActive]);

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
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (embedded && event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) handleSubmit();
      return;
    }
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
      aria-label={embedded ? heading : undefined}
      aria-labelledby={embedded ? undefined : sid("agent-question-title")}
      tabIndex={tabbable ? 0 : -1}
      onKeyDown={handleCardKeyDown}
      className={cn("text-xs text-zinc-200 outline-none", embedded && "min-w-0 [overflow-wrap:anywhere]",
        !embedded && "mx-3 mb-2 max-h-[55%] shrink-0 overflow-auto rounded-lg border border-sky-500/40 bg-zinc-950/95 p-3 shadow-lg")}
    >
      {embedded ? null : <div id={sid("agent-question-header")} className="flex items-center justify-between gap-2">
        <div id={sid("agent-question-heading")} className="flex min-w-0 items-center gap-1.5">
          <MessageCircleQuestion size={14} className="shrink-0 text-sky-300" />
          <p id={sid("agent-question-title")} role="status" className="truncate font-medium text-sky-200">
            {heading}
          </p>
        </div>
        <span id={sid("agent-question-progress")} className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 tabular-nums">
          {questions.length > 1 ? `${safeStep + 1} of ${questions.length}` : "Waiting for your response"}
        </span>
      </div>}

      {questions.length > 1 ? (
        <div id={sid("agent-question-steps")} className="mt-2 flex flex-wrap gap-1">
          {questions.map((item, index) => {
            const answered = isQuestionAnswered(item, drafts[item.id]);
            const active = index === safeStep;
            return (
              <button
                id={sid(`agent-question-step-${index}`)}
                key={item.id}
                type="button"
                disabled={submitting}
                aria-current={active ? "step" : undefined}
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
                <span id={sid(`agent-question-step-${index}-label`)} className="tabular-nums">Q{index + 1}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div id={sid("agent-question-content")} className={cn(!embedded && "mt-2.5", embedded && questions.length > 1 && "mt-3")}>
        <p id={sid("agent-question-prompt")} className={cn("leading-snug font-medium text-zinc-100", embedded ? "text-[13px] select-text" : "text-[12.5px]")}>
          {current.question}
        </p>
        {current.multiSelect && totalOptions > 0 ? (
          <p id={sid("agent-question-multiple")} className="mt-0.5 text-[11px] text-zinc-400">Select all that apply</p>
        ) : null}
      </div>

      <div id={sid("agent-question-options")} className={cn("mt-2 gap-1.5", embedded ? "grid grid-cols-1 items-start @2xl:grid-cols-2" : "flex flex-col")}>
        {current.options.map((option, index) => {
          const picked = draft.selected.includes(option.label);
          return (
            <button
              id={sid(`agent-question-option-${index}`)}
              key={`${current.id}-opt-${index}`}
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
                id={sid(`agent-question-option-${index}-indicator`)}
                className={cn(
                  "mt-0.5 flex size-3.5 shrink-0 items-center justify-center border text-[9px]",
                  current.multiSelect ? "rounded-[3px]" : "rounded-full",
                  picked ? "border-sky-400 bg-sky-500 text-zinc-950" : "border-zinc-600 bg-zinc-950",
                )}
              >
                {picked ? <Check size={9} strokeWidth={3} /> : null}
              </span>
              <span id={sid(`agent-question-option-${index}-body`)} className="min-w-0 flex-1">
                <span id={sid(`agent-question-option-${index}-heading`)} className="flex flex-wrap items-center gap-1.5">
                  <span id={sid(`agent-question-option-${index}-number`)} className="text-[10.5px] text-zinc-500 tabular-nums">{index + 1}.</span>
                  <span id={sid(`agent-question-option-${index}-label`)} className="break-words text-zinc-100">{option.label}</span>
                  {option.recommended ? (
                    <span id={sid(`agent-question-option-${index}-recommended`)} className="rounded bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-medium text-emerald-300">
                      Recommended
                    </span>
                  ) : null}
                </span>
                {option.description ? (
                  <span id={sid(`agent-question-option-${index}-description`)} className="mt-0.5 block text-[11px] leading-snug text-zinc-400">{option.description}</span>
                ) : null}
              </span>
            </button>
          );
        })}

        {totalOptions > 0 ? (
          <div
            id={sid("agent-question-other")}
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
                id={sid("agent-question-other-indicator")}
                className={cn(
                  "flex size-3.5 shrink-0 items-center justify-center border",
                  current.multiSelect ? "rounded-[3px]" : "rounded-full",
                  draft.otherActive ? "border-sky-400 bg-sky-500 text-zinc-950" : "border-zinc-600 bg-zinc-950",
                )}
              >
                {draft.otherActive ? <Check size={9} strokeWidth={3} /> : null}
              </span>
              <span id={sid("agent-question-other-number")} className="font-mono text-[10.5px] text-zinc-500 tabular-nums">{totalOptions + 1}.</span>
              <span id={sid("agent-question-other-label")} className="text-zinc-200">Other</span>
            </button>
            {draft.otherActive ? (
              <input
                id={sid("agent-question-other-input")}
                ref={otherInputRef}
                aria-label="Other answer"
                type="text"
                disabled={submitting}
                value={draft.otherText}
                placeholder="Type your own answer…"
                onChange={(event) => {
                  const value = event.target.value;
                  updateDraft(current.id, (prev) => ({ ...prev, otherActive: true, otherText: value }));
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !(embedded && (event.ctrlKey || event.metaKey))) {
                    event.preventDefault();
                    if (event.repeat) return;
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
            id={sid("agent-question-other-input")}
            ref={otherInputRef}
            aria-labelledby={sid("agent-question-prompt")}
            type="text"
            disabled={submitting}
            value={draft.otherText}
            placeholder="Type your answer…"
            onChange={(event) => {
              const value = event.target.value;
              updateDraft(current.id, (prev) => ({ ...prev, otherActive: true, otherText: value }));
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !(embedded && (event.ctrlKey || event.metaKey))) {
                event.preventDefault();
                if (event.repeat) return;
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
          aria-label="Optional note for the agent"
          type="text"
          disabled={submitting}
          value={note}
          placeholder="Optional note for the agent…"
          onChange={(event) => setNote(event.target.value)}
          className="mt-2 w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:border-sky-500 focus:outline-none"
        />
      ) : null}

      <div id={sid("agent-question-actions")} className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-2">
        <div id={sid("agent-question-skip-actions")} className="flex items-center gap-1.5">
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
        <div id={sid("agent-question-answer-actions")} className="flex flex-wrap items-center gap-1.5">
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
            {submitting ? <Loader2 size={12} className="motion-safe:animate-spin" /> : null}
            {questions.length > 1 ? "Submit answers" : "Submit"}
          </Button>
        </div>
      </div>
    </div>
  );
}
