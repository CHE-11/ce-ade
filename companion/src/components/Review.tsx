"use client";
import { choices, type FileChange, type RequestCard } from "../lib/api";
import { useState } from "react";
import { useConfirm } from "./ConfirmDialog";
const expired = (until: number) => until <= Date.now();
export function Review({
  item,
  submit,
}: {
  item: RequestCard;
  submit: (body: object) => void;
}) {
  const confirm = useConfirm();
  const [error, setError] = useState("");
  if (item.restricted)
    return <article>Restricted request. Review on the desktop.</article>;
  function send(body: object) {
    if (item.expires && expired(item.expires))
      return setError("Request expired. Refresh the chat.");
    submit(body);
  }
  return (
    <article>
      <small>{item.questions ? "Question" : "Permission request"}</small>
      <pre>{item.command}</pre>
      <p>{item.reason}</p>
      {item.paths.map((p) => (
        <code key={p}>{p}</code>
      ))}
      {item.questions ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const fields = new FormData(e.currentTarget);
            const answers = item.questions!.map((q) => ({
              id: q.id,
              selected: fields.getAll("option:" + q.id),
              text: String(fields.get("text:" + q.id) ?? "").trim(),
            }));
            if (answers.some((a) => !a.selected.length && !a.text))
              return setError("Answer every question first.");
            send({ answers, note: fields.get("note") });
          }}
        >
          {item.questions.map((q) => (
            <fieldset key={q.id}>
              <legend>{q.title}</legend>
              {q.options.map((o) => (
                <label key={o}>
                  <input
                    name={"option:" + q.id}
                    value={o}
                    type={q.multiple ? "checkbox" : "radio"}
                  />
                  {o}
                </label>
              ))}
              {q.custom && (
                <input
                  name={"text:" + q.id}
                  placeholder="Your answer"
                  aria-label={q.title}
                />
              )}
            </fieldset>
          ))}
          <input name="note" placeholder="Optional note" aria-label="Note" />
          <button className="primary">Submit answer</button>
          {item.cancel && (
            <button type="button" onClick={() => send({ cancelled: true })}>
              Cancel question
            </button>
          )}
        </form>
      ) : (
        item.decisions.map((d) => (
          <button
            className={d === "once" ? "primary" : "secondary"}
            key={d}
            onClick={() => {
              if (["once", "deny"].includes(d)) {
                send({ decision: d });
                return;
              }
              void confirm({
                title: choices[d] + " for this operation?",
                description: "This changes future permissions.",
                confirmLabel: choices[d],
                danger: d === "never",
              }).then((ok) => {
                if (ok) send({ decision: d });
              });
            }}
          >
            {choices[d]}
          </button>
        ))
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
export function Patch({ file }: { file: FileChange }) {
  const [page, setPage] = useState(0);
  const [fold, collapse] = useState(true);
  if (file.restricted) return <p>Restricted change. Review on the desktop.</p>;
  const lines = file.patch.slice(0, 64000).split("\n");

  return (
    <details>
      <summary>
        {file.path} · {file.status}
      </summary>
      <small>Revision {file.revision}</small>
      <p>{file.notice}</p>
      {file.unrelated && (
        <p role="alert">Includes changes outside this turn.</p>
      )}
      <button onClick={() => collapse(!fold)}>
        {fold ? "Show all context" : "Fold unchanged lines"}
      </button>
      <pre>
        {numberLines(lines.slice(0, (page + 1) * 100), fold, page * 100)}
      </pre>
      {page > 0 && (
        <button onClick={() => setPage(page - 1)}>Previous lines</button>
      )}
      {lines.length > (page + 1) * 100 && (
        <button onClick={() => setPage(page + 1)}>Next lines</button>
      )}
      {file.patch.length > 64000 &&
        "Preview truncated. Open on desktop for full details."}
    </details>
  );
}
function numberLines(lines: string[], fold: boolean, offset: number) {
  let before = 0,
    after = 0;
  return lines.map((line, i) => {
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (h) {
      before = Number(h[1]);
      after = Number(h[2]);
    }
    const kind = line[0];
    const number =
      h || (!before && !after)
        ? ""
        : String(kind === "-" ? before : after).padStart(4) + "  ";
    if (!h && (before || after)) {
      if (kind !== "+") before++;
      if (kind !== "-") after++;
    }
    if (i < offset) return null;
    if (
      fold &&
      kind === " " &&
      lines[i - 1]?.startsWith(" ") &&
      lines[i + 1]?.startsWith(" ")
    )
      return lines[i - 2]?.startsWith(" ") ? null : "…\n";
    return (
      <span
        key={i}
        className={kind === "+" ? "add" : kind === "-" ? "del" : ""}
      >
        {number}
        {line
          .split(
            /(\b(?:const|let|function|return|if|else|import|export|async|await|pub|fn|class|true|false|null)\b)/g,
          )
          .map((part, j) => (j % 2 ? <b key={j}>{part}</b> : part))}
        {"\n"}
      </span>
    );
  });
}
