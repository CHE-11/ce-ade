import { CircleCheck, CircleDashed, CircleDot, CircleMinus, CircleX, ExternalLink } from "lucide-react";
import type { PullRequestCheck } from "../../../../../types/git";
import { cn } from "../../../lib/cn";
import { checkTone } from "../../../lib/pull-requests";
import { domId } from "../../../lib/tree";

type PullRequestChecksProps = {
  checks: PullRequestCheck[];
  onOpenUrl: (url: string) => void;
};

const ICONS = {
  success: CircleCheck,
  failure: CircleX,
  pending: CircleDot,
  neutral: CircleMinus,
  skipped: CircleDashed,
};

const ORDER = { failure: 0, pending: 1, success: 2, neutral: 3, skipped: 4 };

export function PullRequestChecks({ checks, onOpenUrl }: PullRequestChecksProps) {
  if (checks.length === 0) {
    return (
      <p id="pr-checks-empty" className="px-4 py-4 text-sm text-zinc-500">
        No checks ran on the latest commit.
      </p>
    );
  }
  const sorted = [...checks].sort((left, right) => ORDER[left.state] - ORDER[right.state]);
  return (
    <ul id="pr-checks" className="min-h-0 flex-1 overflow-auto">
      {sorted.map((check) => {
        const Icon = ICONS[check.state];
        const key = `${check.name}-${check.state}`;
        const githubLink = check.url?.startsWith("https://github.com/") ? check.url : null;
        return (
          <li id={domId("pr-check", key)} key={key} className="flex items-center gap-3 border-b border-zinc-900 px-4 py-2">
            <Icon id={domId("pr-check-icon", key)} aria-label={check.state} className={cn("size-4 shrink-0", checkTone(check.state))} />
            <span id={domId("pr-check-text", key)} className="flex min-w-0 flex-1 flex-col">
              <span id={domId("pr-check-name", key)} className="truncate text-sm text-zinc-200">
                {check.name}
              </span>
              {check.description ? (
                <span id={domId("pr-check-description", key)} className="truncate text-xs text-zinc-500" title={check.description}>
                  {check.description}
                </span>
              ) : null}
            </span>
            {githubLink ? (
              <button
                id={domId("pr-check-open", key)}
                type="button"
                onClick={() => onOpenUrl(githubLink)}
                className="inline-flex shrink-0 items-center gap-1 text-xs text-sky-400 hover:text-sky-300 hover:underline"
              >
                <ExternalLink id={domId("pr-check-open-icon", key)} className="size-3" />
                Details
              </button>
            ) : check.url ? (
              <span id={domId("pr-check-url", key)} className="max-w-48 shrink-0 truncate text-xs text-zinc-500" title={check.url}>
                {check.url}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
