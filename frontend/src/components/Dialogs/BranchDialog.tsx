import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { BranchDeletion, RepoBranch } from "../../../../types/git";
import { listBranches } from "../../lib/git-client";
import { messageOf } from "../../lib/tree";
import { cn } from "../../lib/cn";
import { Button } from "../Button";
import { Dialog } from "./Dialog";

const fieldClass =
  "min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";

type Pending = { kind: "checkout"; name: string } | { kind: "create" } | { kind: "delete"; name: string };

type Deleting = {
  branch: RepoBranch;
  step: "confirm" | "force";
  remote: boolean;
};

type BranchDialogProps = {
  repoPath: string;
  dirty: boolean;
  detached: boolean;
  busy: boolean;
  onClose: () => void;
  onCheckout: (name: string) => Promise<void>;
  onCreate: (name: string) => Promise<void>;
  onDelete: (name: string, force: boolean, remote: boolean) => Promise<BranchDeletion>;
};

function branchDomId(branch: RepoBranch, index: number) {
  const slug = branch.name.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return `branch-option-${branch.kind}-${slug || "unnamed"}-${index}`;
}

function sameBranch(left: RepoBranch, right: RepoBranch) {
  return left.kind === right.kind && left.name === right.name;
}

function pendingLabel(pending: Pending) {
  if (pending.kind === "create") {
    return "Creating branch…";
  }
  if (pending.kind === "delete") {
    return `Deleting ${pending.name}…`;
  }
  return `Switching to ${pending.name}…`;
}

export function BranchDialog({ repoPath, dirty, detached, busy, onClose, onCheckout, onCreate, onDelete }: BranchDialogProps) {
  const [branches, setBranches] = useState<RepoBranch[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [deleting, setDeleting] = useState<Deleting | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const preferName = useRef(dirty);
  const loadToken = useRef(0);
  const shownError = actionError ?? loadError;
  const locked = busy || pending !== null;

  useEffect(() => {
    const node = preferName.current ? nameRef.current : filterRef.current;
    node?.focus();
  }, []);

  const loadBranches = useCallback(async () => {
    const token = ++loadToken.current;
    setLoadError(null);
    try {
      const next = await listBranches(repoPath);
      if (token === loadToken.current) {
        setBranches(next);
      }
    } catch (caught) {
      if (token === loadToken.current) {
        setBranches([]);
        setLoadError(messageOf(caught));
      }
    } finally {
      if (token === loadToken.current) {
        setLoading(false);
      }
    }
  }, [repoPath]);

  useEffect(() => {
    setLoading(true);
    void loadBranches();
    return () => {
      loadToken.current += 1;
    };
  }, [loadBranches]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) {
      return branches;
    }
    return branches.filter((branch) => {
      const upstream = branch.upstream ?? "";
      return branch.name.toLowerCase().includes(needle) || upstream.toLowerCase().includes(needle);
    });
  }, [branches, query]);

  const requestClose = () => {
    if (pending) {
      return;
    }
    onClose();
  };

  const checkout = async (branch: RepoBranch) => {
    if (branch.current || locked) {
      return;
    }
    setActionError(null);
    setPending({ kind: "checkout", name: branch.name });
    try {
      await onCheckout(branch.name);
      onClose();
    } catch (caught) {
      setActionError(messageOf(caught));
      setPending(null);
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const next = name.trim();
    if (!next || locked) {
      return;
    }
    setActionError(null);
    setPending({ kind: "create" });
    try {
      await onCreate(next);
      onClose();
    } catch (caught) {
      setActionError(messageOf(caught));
      setPending(null);
    }
  };

  const askDelete = (branch: RepoBranch) => {
    if (branch.current || locked) {
      return;
    }
    setActionError(null);
    setDeleting({ branch, step: "confirm", remote: false });
  };

  const runDelete = async (force: boolean) => {
    if (!deleting || locked) {
      return;
    }
    const { branch, remote } = deleting;
    setActionError(null);
    setPending({ kind: "delete", name: branch.name });
    try {
      const result = await onDelete(branch.name, force, branch.kind === "remote" || remote);
      if (result.unmerged) {
        setDeleting({ ...deleting, step: "force" });
      } else {
        setDeleting(null);
        await loadBranches();
      }
    } catch (caught) {
      setActionError(messageOf(caught));
    } finally {
      setPending(null);
    }
  };

  return (
    <Dialog id="branch-dialog" title="Branches" open onClose={requestClose} panelClassName="max-w-md">
      <p id="branch-dialog-copy" className="text-sm text-zinc-300">
        Switch to another branch, create a new one from where you are, or delete branches you no longer need. Uncommitted changes come along when the other branch can take them.
      </p>
      {detached ? (
        <p id="branch-dialog-detached" className="mt-2 text-sm text-amber-300">
          HEAD is detached. A new branch keeps this commit and your changes.
        </p>
      ) : null}
      <label
        id="branch-filter-label"
        htmlFor="branch-filter"
        className="mt-4 mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase"
      >
        Branches
      </label>
      <input
        id="branch-filter"
        ref={filterRef}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        disabled={locked}
        autoComplete="off"
        spellCheck={false}
        placeholder="Filter branches"
        className={cn(fieldClass, "w-full")}
      />
      {loading ? (
        <p id="branch-list-loading" className="mt-3 text-sm text-zinc-500">
          Loading branches…
        </p>
      ) : (
        <div id="branch-list" className="mt-2 max-h-64 overflow-auto rounded-md border border-zinc-800">
          {visible.length === 0 ? (
            <p id="branch-list-empty" className="px-2 py-3 text-sm text-zinc-500">
              {query.trim() ? "No branches match." : "No branches yet."}
            </p>
          ) : (
            <ul id="branch-list-items" className="p-1">
              {visible.map((branch, index) => {
                const id = branchDomId(branch, index);
                const marked = deleting !== null && sameBranch(deleting.branch, branch);
                const meta = (
                  <>
                    <span id={`${id}-name`} className="min-w-0 flex-1 truncate">
                      {branch.name}
                    </span>
                    {branch.kind === "remote" ? (
                      <span id={`${id}-kind`} className="shrink-0 text-[10px] font-medium tracking-wide text-zinc-500 uppercase">
                        Remote
                      </span>
                    ) : null}
                    {branch.upstream ? (
                      <span id={`${id}-upstream`} className="max-w-40 shrink-0 truncate text-xs text-zinc-500" title={branch.upstream}>
                        {branch.upstream}
                      </span>
                    ) : null}
                    {branch.current ? (
                      <span id={`${id}-current`} className="shrink-0 text-xs text-sky-300">
                        Current
                      </span>
                    ) : null}
                  </>
                );
                return (
                  <li
                    id={`${id}-item`}
                    key={`${branch.kind}:${branch.name}`}
                    className={cn("group flex list-none items-center gap-1 rounded", marked && "bg-red-950/40")}
                  >
                    {branch.current ? (
                      <div id={id} aria-current="true" title="Current branch" className="flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-1.5 text-sm text-sky-100">
                        {meta}
                      </div>
                    ) : (
                      <>
                        <button
                          id={id}
                          type="button"
                          disabled={locked}
                          title={
                            branch.kind === "remote"
                              ? "Check out this remote branch. Uncommitted changes come along when they fit."
                              : "Switch to this branch. Uncommitted changes come along when they fit."
                          }
                          onClick={() => void checkout(branch)}
                          className="flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-zinc-100 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {meta}
                        </button>
                        <button
                          id={`${id}-delete`}
                          type="button"
                          disabled={locked}
                          title={branch.kind === "remote" ? `Delete ${branch.name} from the remote` : `Delete ${branch.name}`}
                          aria-label={branch.kind === "remote" ? `Delete ${branch.name} from the remote` : `Delete ${branch.name}`}
                          onClick={() => askDelete(branch)}
                          className={cn(
                            "shrink-0 rounded p-1.5 text-zinc-500 opacity-0 hover:bg-zinc-800 hover:text-red-400 focus-visible:opacity-100 group-hover:opacity-100 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-zinc-500",
                            marked && "text-red-400 opacity-100",
                          )}
                        >
                          <Trash2 id={`${id}-delete-icon`} className="size-3.5" />
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {deleting ? (
        <div id="branch-delete-panel" className="mt-3 rounded-md border border-red-900/60 bg-red-950/20 p-3">
          <p id="branch-delete-copy" className="text-sm text-zinc-200">
            {deleting.branch.kind === "remote"
              ? `Delete ${deleting.branch.name} from the remote? This affects everyone using it.`
              : deleting.step === "force"
                ? `${deleting.branch.name} has commits that aren't merged. Force delete loses them unless they are pushed elsewhere.`
                : `Delete branch ${deleting.branch.name}?`}
          </p>
          {deleting.branch.kind === "local" && deleting.branch.upstream ? (
            <label id="branch-delete-remote-label" htmlFor="branch-delete-remote" className="mt-2 flex items-center gap-2 text-sm text-zinc-300">
              <input
                id="branch-delete-remote"
                type="checkbox"
                checked={deleting.remote}
                disabled={locked}
                onChange={(event) => setDeleting({ ...deleting, remote: event.target.checked })}
                className="accent-red-500"
              />
              <span id="branch-delete-remote-text">
                Also delete {deleting.branch.name} on the remote ({deleting.branch.upstream})
              </span>
            </label>
          ) : null}
          <div id="branch-delete-actions" className="mt-3 flex justify-end gap-2">
            <Button id="branch-delete-cancel" variant="ghost" size="sm" disabled={pending !== null} onClick={() => setDeleting(null)}>
              <span id="branch-delete-cancel-label">Cancel</span>
            </Button>
            <Button
              id="branch-delete-confirm"
              variant="destructive"
              size="sm"
              disabled={locked}
              onClick={() => void runDelete(deleting.step === "force")}
            >
              <span id="branch-delete-confirm-label">
                {deleting.branch.kind === "remote" ? "Delete from remote" : deleting.step === "force" ? "Force delete" : "Delete"}
              </span>
            </Button>
          </div>
        </div>
      ) : null}
      {pending ? (
        <p id="branch-dialog-pending" className="mt-3 text-xs text-zinc-400">
          {pendingLabel(pending)}
        </p>
      ) : null}
      {shownError ? (
        <p id="branch-dialog-error" className="mt-3 text-sm text-red-400">
          {shownError}
        </p>
      ) : null}
      <form id="branch-create-form" className="mt-4 border-t border-zinc-800 pt-3" onSubmit={(event) => void create(event)}>
        <label
          id="branch-create-label"
          htmlFor="branch-create-name"
          className="mb-1 block text-xs font-semibold tracking-wide text-zinc-500 uppercase"
        >
          New branch
        </label>
        <p id="branch-create-hint" className="mb-2 text-xs text-zinc-500">
          {dirty ? "Starts at this commit and keeps the uncommitted changes." : "Starts at this commit."}
        </p>
        <div id="branch-create-row" className="flex gap-2">
          <input
            id="branch-create-name"
            ref={nameRef}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setActionError(null);
            }}
            disabled={locked}
            autoComplete="off"
            spellCheck={false}
            placeholder="Branch name"
            className={fieldClass}
          />
          <Button id="branch-create-submit" variant="primary" type="submit" disabled={locked || name.trim().length === 0}>
            <span id="branch-create-submit-label">{pending?.kind === "create" ? "Creating…" : "Create"}</span>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
