import { Check, Copy, Eye, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SecurityAction, SecurityPlan } from "../../../../types/git";
import { securityPlan } from "../../lib/git-client";
import { messageOf } from "../../lib/tree";
import { Button } from "../Button";
import { Dialog } from "../Dialogs/Dialog";

type SecurityPanelProps = {
  repoPath: string | null;
  ready: boolean;
  planToken: number;
  onClose: () => void;
  onRunScript: (path: string, scriptId: string) => void;
  onError: (message: string) => void;
};

export function SecurityPanel({ repoPath, ready, planToken, onClose, onRunScript, onError }: SecurityPanelProps) {
  const disabled = repoPath === null || !ready;
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [view, setView] = useState<{ id: string; label: string; text: string } | null>(null);
  const [plan, setPlan] = useState<SecurityPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    if (!repoPath) {
      setPlan(null);
      setPlanError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setPlan(null);
    setLoading(true);
    setPlanError(null);
    void securityPlan(repoPath)
      .then((next) => {
        if (!cancelled) {
          setPlan(next);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          const message = messageOf(caught);
          setPlan(null);
          setPlanError(message);
          onErrorRef.current(message);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath, planToken]);

  const copyCommand = (action: SecurityAction) => {
    void navigator.clipboard
      .writeText(action.command)
      .then(() => {
        setCopiedId(action.id);
        window.setTimeout(() => {
          setCopiedId((current) => (current === action.id ? null : current));
        }, 1500);
      })
      .catch((caught: unknown) => onError(messageOf(caught)));
  };

  const groups = groupActions(plan?.actions ?? []);
  const builtinCount = plan?.actions.filter((action) => action.kind === "builtin").length ?? 0;

  return (
    <aside id="security-panel" className="flex min-h-0 w-full flex-1 flex-col bg-zinc-950">
      <header id="security-panel-header" className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2">
        <h2 id="security-panel-title" className="text-sm font-semibold text-zinc-100">
          Security
        </h2>
        <Button
          id="security-panel-close"
          variant="ghost"
          size="sm"
          className="size-7 px-0"
          aria-label="Back to the repository"
          title="Back to the repository"
          onClick={onClose}
        >
          <X id="security-panel-close-icon" className="size-3.5" />
        </Button>
      </header>
      <p id="security-panel-repo" className="truncate border-b border-zinc-800 px-3 py-2 text-xs text-zinc-500" title={repoPath ?? undefined}>
        {repoPath ?? "No repository selected"}
      </p>
      {plan ? (
        <p id="security-panel-manifests" className="truncate border-b border-zinc-800 px-3 py-2 text-xs text-zinc-400" title={plan.manifests.join(", ")}>
          {plan.manifests.length > 0 ? `Found ${plan.manifests.join(", ")}` : "No dependency manifests in this repository."}
        </p>
      ) : null}
      <div id="security-panel-actions" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3">
        {loading && !plan ? (
          <p id="security-panel-loading" className="px-1 text-xs text-zinc-500">
            Checking this repository…
          </p>
        ) : null}
        {planError ? (
          <p id="security-panel-error" className="px-1 text-xs text-red-400" role="alert">
            {planError}
          </p>
        ) : null}
        {plan && plan.matchOnly && builtinCount === 0 ? (
          <p id="security-panel-empty" className="px-1 text-xs text-zinc-400">
            Nothing in this repository matches the scanners you turned on.
          </p>
        ) : null}
        {groups.map((group) => (
          <section id={`security-group-${group.slug}`} key={group.name} className="flex flex-col gap-1">
            <h3 id={`security-group-${group.slug}-label`} className="px-1 text-[10px] font-semibold tracking-wide text-zinc-500 uppercase">
              {group.name}
            </h3>
            {group.actions.map((action) => (
              <div id={`security-script-row-${action.id}`} key={action.id} className="flex items-center gap-0.5">
                <Button
                  id={`security-script-${action.id}`}
                  variant="ghost"
                  size="sm"
                  className="h-auto min-w-0 flex-1 justify-start px-2 py-1.5 text-left whitespace-normal"
                  disabled={disabled}
                  title={!repoPath ? "Select a repository first" : !ready ? "Opening the terminal" : `Run ${action.label} in this repository`}
                  onClick={() => {
                    if (repoPath) {
                      onRunScript(repoPath, action.id);
                    }
                  }}
                >
                  <span id={`security-script-${action.id}-label`}>{action.label}</span>
                </Button>
                <Button
                  id={`security-script-${action.id}-view`}
                  variant="ghost"
                  size="sm"
                  className="size-7 shrink-0 px-0"
                  aria-label={`View ${action.label}`}
                  title={`View ${action.label}`}
                  onClick={() => setView({ id: action.id, label: action.label, text: action.command })}
                >
                  <Eye id={`security-script-${action.id}-view-icon`} className="size-3.5" />
                </Button>
                <Button
                  id={`security-script-${action.id}-copy`}
                  variant="ghost"
                  size="sm"
                  className="size-7 shrink-0 px-0"
                  aria-label={copiedId === action.id ? `Copied ${action.label}` : `Copy ${action.label}`}
                  title={copiedId === action.id ? "Copied" : `Copy ${action.label}`}
                  onClick={() => copyCommand(action)}
                >
                  {copiedId === action.id ? (
                    <Check id={`security-script-${action.id}-copy-icon`} className="size-3.5 text-emerald-300" />
                  ) : (
                    <Copy id={`security-script-${action.id}-copy-icon`} className="size-3.5" />
                  )}
                </Button>
              </div>
            ))}
          </section>
        ))}
      </div>
      <Dialog
        id="security-script-dialog"
        title={view?.label ?? "Command"}
        open={view !== null}
        onClose={() => setView(null)}
        panelClassName="max-w-3xl"
        headerActions={
          <Button id="security-script-dialog-close" variant="ghost" size="sm" className="size-7 px-0" aria-label="Close command" title="Close" onClick={() => setView(null)}>
            <X id="security-script-dialog-close-icon" className="size-3.5" />
          </Button>
        }
      >
        <pre id="security-script-dialog-text" className="font-mono text-xs leading-5 whitespace-pre text-zinc-200">
          {view?.text}
        </pre>
      </Dialog>
    </aside>
  );
}

function groupActions(actions: readonly SecurityAction[]) {
  const groups: { name: string; slug: string; actions: SecurityAction[] }[] = [];
  for (const action of actions) {
    const slug = groupSlug(action.group);
    const existing = groups.find((group) => group.slug === slug);
    if (existing) {
      existing.actions.push(action);
    } else {
      groups.push({ name: action.group, slug, actions: [action] });
    }
  }
  return groups;
}

function groupSlug(group: string) {
  const slug = group.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return slug || "group";
}
