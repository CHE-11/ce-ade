import { useId, useState } from "react";
import { ChatMarkdown } from "./ChatMarkdown";
import type { Action, ApprovalAsk, Request } from "../lib/catalog";
import { ApprovalAskDialog } from "./ApprovalAskDialog";
import { useConfirm } from "./ConfirmDialog";
type Decision = Extract<Request, { kind: "decide" }>;
type Choice = { choice: NonNullable<Action["choices"]>[number]; part: string; label: string; className?: string };
const approvalRows: Choice[][] = [
  [{ choice: "never", part: "never", label: "Never Allow", className: "approvalNever" },
    { choice: "deny", part: "deny", label: "Deny", className: "primary" }],
  [{ choice: "allowTurn", part: "turn", label: "Allow in this Turn" },
    { choice: "once", part: "once", label: "Allow Once", className: "approvalOnce" }],
  [{ choice: "allowChat", part: "chat", label: "Allow All in this Chat" },
    { choice: "alwaysProject", part: "project", label: "Always Allow in Project" },
    { choice: "alwaysAny", part: "any", label: "Always Allow in All Projects" }],
];
const cnRow = (count: number) => "approvalRow" + (count === 2 ? " approvalRowPair" : count === 3 ? " approvalRowTriple" : "");
export function AttentionActions({
  action,
  id,
  submit,
  allowed,
  canSend,
  approvalAsk,
  review,
  asking,
}: {
  action: Action;
  id: string;
  submit: (r: Request) => void;
  allowed: boolean;
  canSend: boolean;
  approvalAsk?: ApprovalAsk;
  review?: string;
  asking?: boolean;
}) {
  const confirm = useConfirm();
  const [revision, edit] = useState("");
  const [askOpen, setAskOpen] = useState(false);
  const approvalKey = id + "-" + action.id + "-" + useId().replace(/:/g, "");
  const [selected, set] = useState<Record<string, string[]>>({});
  const [other, write] = useState<Record<string, string>>({});
  const answers = action.questions?.map((q) => ({
    id: q.id,
    selected: selected[q.id] ?? [],
    other: other[q.id]?.trim() || undefined,
  }));
  async function choose(choice: Decision["choice"]) {
    const remembered = ["alwaysProject", "alwaysAny", "never"].includes(choice);
    const scoped = choice === "allowTurn" || choice === "allowChat";
    const build = choice === "build";
    if (remembered || scoped || build) {
      const ok = await confirm(
        remembered
          ? {
              title:
                choice === "alwaysAny"
                  ? "Always allow this action across all desktop projects?"
                  : choice === "alwaysProject"
                    ? "Always allow this action in this project?"
                    : "Remember this denial on the desktop?",
              confirmLabel:
                choice === "never" ? "Remember denial" : "Always allow",
              danger: choice === "never",
            }
          : scoped
            ? {
                title:
                  choice === "allowTurn"
                    ? "Allow later approval asks for this turn on the desktop?"
                    : "Allow later approval asks for this chat on the desktop?",
                confirmLabel: choice === "allowTurn" ? "Allow in this Turn" : "Allow All in this Chat",
              }
            : {
                title: "Start building this plan on the desktop?",
                confirmLabel: "Build plan",
              },
      );
      if (!ok) return;
    }
    submit({ kind: "decide", id, action: action.id, choice, answers, text: revision });
  }
  return (
    <aside className={action.kind === "approval" ? "approvalCard" : undefined}>
      {action.kind === "approval" ? (
        <div id={"approval-head-" + approvalKey} className="approvalHeader">
          <strong>{action.title}</strong>
          {approvalAsk && <button
            id={"approval-ask-ai-" + approvalKey}
            type="button"
            className="plain approvalAskTop"
            onClick={() => setAskOpen(true)}
          >
            Ask AI
          </button>}
        </div>
      ) : (
        <strong>{action.title}</strong>
      )}
      {action.reason ? <p id={"approval-reason-" + action.id}>Flagged by {action.reason}</p> : null}
      {action.kind === "plan" ? (
        <ChatMarkdown>{action.body}</ChatMarkdown>
      ) : (
        <p style={{ whiteSpace: "pre-wrap" }}>{action.body}</p>
      )}
      <fieldset disabled={!allowed}>
        {action.questions?.map((q) => (
          <fieldset key={q.id}>
            <legend>{q.question}</legend>
            {q.options.map((o) => (
              <label key={o.label}>
                <input
                  type={q.multiSelect ? "checkbox" : "radio"}
                  name={q.id}
                  checked={selected[q.id]?.includes(o.label) ?? false}
                  onChange={(e) =>
                    set({
                      ...selected,
                      [q.id]: q.multiSelect
                        ? e.target.checked
                          ? [...(selected[q.id] ?? []), o.label]
                          : selected[q.id].filter((v) => v !== o.label)
                        : [o.label],
                    })
                  }
                />
                <span>
                  {o.label}
                  {o.recommended ? " (Recommended)" : ""}
                  <small>{o.description}</small>
                </span>
              </label>
            ))}
            <input
              aria-label={"Your answer to " + q.question}
              placeholder="Your answer"
              value={other[q.id] ?? ""}
              onChange={(e) => write({ ...other, [q.id]: e.target.value })}
            />
          </fieldset>
        ))}
        {action.kind === "question" && (
          <button
            className="primary"
            disabled={answers?.some((a) => !a.selected.length && !a.other)}
            onClick={() => choose("answer")}
          >
            Submit answers
          </button>
        )}
        {action.kind === "approval" && (
          <div id={"approval-choices-" + approvalKey} className="approvalChoices" role="group" aria-label="Approval choices">
            {approvalRows.map(row => row.filter(({ choice }) => !action.choices || action.choices.includes(choice)))
              .filter(row => row.length).map(row => (
                <div key={row[0].part} id={"approval-row-" + row[0].part + "-" + approvalKey}
                  className={cnRow(row.length)}>
                  {row.map(({ choice, part, label, className }) => (
                    <button key={part} id={"approval-" + part + "-" + approvalKey} type="button" className={className}
                      onClick={() => choose(choice)}>
                      {label}
                    </button>
                  ))}
                </div>
              ))}
          </div>
        )}
        {action.kind === "plan" && (
          <>
            <textarea
              aria-label="Plan feedback"
              placeholder="Request changes…"
              value={revision}
              onChange={(e) => edit(e.target.value)}
            />
            <div className="choices">
              <button disabled={!canSend || !revision.trim()} onClick={() => choose("revise")}>
                Request changes
              </button>
              <button
                disabled={!action.build || !canSend}
                className="primary"
                onClick={() => choose("build")}
              >
                Build plan
              </button>
            </div>
          </>
        )}
      </fieldset>
      {!allowed && <small>Decisions unavailable. Check desktop permissions and connection.</small>}
      {action.kind === "approval" && approvalAsk && (
        <ApprovalAskDialog
          open={askOpen}
          command={action.body}
          options={approvalAsk}
          review={review}
          busy={!!asking}
          onAsk={(model, thinking) => submit({ kind: "askApproval", id, action: action.id, model, thinking })}
          onClose={() => setAskOpen(false)}
        />
      )}
    </aside>
  );
}
