import { useState } from "react";
import Markdown from "react-markdown";
import type { Action, Request } from "../lib/catalog";
import { useConfirm } from "./ConfirmDialog";
type Decision = Extract<Request, { kind: "decide" }>;
export function AttentionActions({
  action,
  id,
  submit,
  allowed,
  canSend,
}: {
  action: Action;
  id: string;
  submit: (r: Request) => void;
  allowed: boolean;
  canSend: boolean;
}) {
  const confirm = useConfirm();
  const [revision, edit] = useState("");
  const [selected, set] = useState<Record<string, string[]>>({});
  const [other, write] = useState<Record<string, string>>({});
  const answers = action.questions?.map((q) => ({
    id: q.id,
    selected: selected[q.id] ?? [],
    other: other[q.id]?.trim() || undefined,
  }));
  async function choose(choice: Decision["choice"]) {
    const remembered = ["alwaysProject", "alwaysAny", "never"].includes(choice);
    const once = choice === "once" || choice === "build";
    if (remembered || once) {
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
          : {
              title:
                choice === "once"
                  ? "Allow this action once on the desktop?"
                  : "Start building this plan on the desktop?",
              confirmLabel: choice === "once" ? "Allow once" : "Build plan",
            },
      );
      if (!ok) return;
    }
    submit({ kind: "decide", id, action: action.id, choice, answers, text: revision });
  }
  return (
    <aside>
      <strong>{action.title}</strong>
      {action.kind === "plan" ? (
        <Markdown>{action.body}</Markdown>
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
          <div className="choices">
            <button onClick={() => choose("deny")}>Deny</button>
            <button className="primary" onClick={() => choose("once")}>
              Allow once
            </button>
          </div>
        )}
        {action.kind === "approval" && (
          <details>
            <summary>Remember decision</summary>
            <button onClick={() => choose("alwaysProject")}>Always allow in project</button>
            <button onClick={() => choose("alwaysAny")}>Always allow in all projects</button>
            <button onClick={() => choose("never")}>Never allow</button>
          </details>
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
    </aside>
  );
}
