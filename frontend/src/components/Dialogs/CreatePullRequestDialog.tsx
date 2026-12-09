import { GitPullRequestCreate, Loader2, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { CreatePullRequestRequest, LastCommit, RepoBranch, RepoStatus } from "../../../../types/git";
import { generatePullRequestDescription, listBranches } from "../../lib/git-client";
import { messageOf } from "../../lib/tree";
import { Button } from "../Button";
import { Dialog } from "./Dialog";

const fieldClass =
  "w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";

type CreatePullRequestDialogProps = {
  repoPath: string;
  status: RepoStatus;
  headCommit: LastCommit | null;
  prompt: string;
  openaiReady: boolean | null;
  onClose: () => void;
  onCreate: (request: CreatePullRequestRequest) => Promise<string | null>;
};

function titleFromBranch(branch: string) {
  const words = branch.replace(/^[^/]+\//, "").replace(/[-_]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

function baseOptions(branches: RepoBranch[], current: string) {
  const names = new Set<string>();
  for (const branch of branches) {
    const name = branch.kind === "remote" ? branch.name.replace(/^[^/]+\//, "") : branch.name;
    if (name && name !== current && name !== "HEAD") {
      names.add(name);
    }
  }
  return [...names].sort((left, right) => left.localeCompare(right));
}

export function CreatePullRequestDialog({ repoPath, status, headCommit, prompt, openaiReady, onClose, onCreate }: CreatePullRequestDialogProps) {
  const branch = status.branch;
  const [branches, setBranches] = useState<RepoBranch[]>([]);
  const [base, setBase] = useState(status.defaultBranch ?? "main");
  const [title, setTitle] = useState(() => {
    const subject = headCommit?.message.split("\n")[0]?.trim() ?? "";
    return subject || titleFromBranch(branch);
  });
  const [body, setBody] = useState(() => headCommit?.message.split("\n").slice(1).join("\n").trim() ?? "");
  const [draft, setDraft] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<"create" | "ai" | null>(null);

  useEffect(() => {
    let cancelled = false;
    void listBranches(repoPath)
      .then((next) => {
        if (!cancelled) setBranches(next);
      })
      .catch((caught) => {
        if (!cancelled) setError(messageOf(caught));
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath]);

  const options = useMemo(() => {
    const names = baseOptions(branches, branch);
    return names.includes(base) ? names : [base, ...names];
  }, [branches, branch, base]);

  const needsPush = status.upstream === null || status.ahead > 0;
  const pushNote =
    status.upstream === null
      ? `${branch} is not on GitHub yet. It will be pushed first.`
      : status.ahead > 0
        ? `${status.ahead} ${status.ahead === 1 ? "commit" : "commits"} on ${branch} will be pushed first.`
        : null;
  const locked = working !== null;
  const canSubmit = !locked && title.trim().length > 0 && base.trim().length > 0 && base !== branch;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSubmit) return;
    setWorking("create");
    setError(null);
    const failure = await onCreate({ base, title: title.trim(), body, draft });
    setWorking(null);
    if (failure) {
      setError(failure);
    }
  };

  const writeWithAi = async () => {
    setWorking("ai");
    setError(null);
    try {
      const generated = await generatePullRequestDescription(repoPath, base, prompt);
      setTitle(generated.subject);
      setBody(generated.description);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setWorking(null);
    }
  };

  return (
    <Dialog
      id="create-pr-dialog"
      title="Open a pull request"
      open
      onClose={() => {
        if (!locked) onClose();
      }}
      panelClassName="max-w-3xl"
    >
      <form id="create-pr-form" className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
        <div id="create-pr-branches" className="flex flex-wrap items-center gap-2 text-sm">
          <label id="create-pr-base-label" htmlFor="create-pr-base" className="text-zinc-400">
            Merge into
          </label>
          <select
            id="create-pr-base"
            value={base}
            disabled={locked}
            onChange={(event) => setBase(event.target.value)}
            className="h-8 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-sm text-zinc-100"
          >
            {options.map((name) => (
              <option id={`create-pr-base-${name.replace(/[^a-zA-Z0-9]+/g, "-")}`} key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <span id="create-pr-from" className="text-zinc-400">
            from
          </span>
          <span id="create-pr-head" className="rounded bg-zinc-800 px-1.5 py-0.5 text-sky-300">
            {branch}
          </span>
        </div>
        {pushNote ? (
          <p id="create-pr-push-note" className="rounded-md border border-sky-900 bg-sky-950/40 px-3 py-2 text-xs text-sky-200">
            {pushNote}
          </p>
        ) : null}
        <div id="create-pr-title-row" className="flex flex-col gap-1">
          <div id="create-pr-title-head" className="flex items-center justify-between">
            <label id="create-pr-title-label" htmlFor="create-pr-title" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
              Title
            </label>
            <Button
              id="create-pr-ai"
              variant="ghost"
              size="xs"
              disabled={locked || openaiReady === false}
              title={openaiReady === false ? "Add an OpenAI key in AI settings to write this with AI" : `Write the title and description from the commits that are not on ${base}`}
              onClick={() => void writeWithAi()}
            >
              {working === "ai" ? <Loader2 id="create-pr-ai-spinner" className="size-3.5 animate-spin" /> : <Sparkles id="create-pr-ai-icon" className="size-3.5" />}
              <span id="create-pr-ai-label">{working === "ai" ? "Writing…" : "Write with AI"}</span>
            </Button>
          </div>
          <input id="create-pr-title" autoFocus value={title} disabled={locked} onChange={(event) => setTitle(event.target.value)} className={fieldClass} />
        </div>
        <div id="create-pr-body-row" className="flex flex-col gap-1">
          <label id="create-pr-body-label" htmlFor="create-pr-body" className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
            Description
          </label>
          <textarea
            id="create-pr-body"
            value={body}
            disabled={locked}
            onChange={(event) => setBody(event.target.value)}
            rows={12}
            placeholder="What changed and why. Markdown works."
            className={`${fieldClass} resize-y font-mono text-xs`}
          />
        </div>
        <label id="create-pr-draft-label" className="flex items-center gap-2 text-sm text-zinc-300">
          <input id="create-pr-draft" type="checkbox" className="size-4 accent-sky-500" checked={draft} disabled={locked} onChange={(event) => setDraft(event.target.checked)} />
          Open as a draft
        </label>
        {error ? (
          <p id="create-pr-error" className="text-sm text-red-400">
            {error}
          </p>
        ) : null}
        <div id="create-pr-actions" className="flex justify-end gap-2">
          <Button id="create-pr-cancel" onClick={onClose} disabled={locked}>
            Cancel
          </Button>
          <Button id="create-pr-submit" type="submit" variant="primary" disabled={!canSubmit}>
            {working === "create" ? <Loader2 id="create-pr-submit-spinner" className="size-4 animate-spin" /> : <GitPullRequestCreate id="create-pr-submit-icon" className="size-4" />}
            <span id="create-pr-submit-label">{needsPush ? "Push and open" : draft ? "Open draft" : "Open pull request"}</span>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
