import { ArrowUpRight, Ban, Check, Eye, FilePen, Loader2, MessageCircleQuestion, MoreHorizontal, ShieldAlert, ShieldCheck, Sparkles, SquareTerminal } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import type { AgentPermissionDecision } from "../../../../types/agents";
import { AgentApprovalAsk } from "../Agent/AgentApprovalAsk";
import { AgentQuestionCard } from "../Agent/AgentQuestionCard";
import { Button } from "../Button";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../ContextMenu";
import { cn } from "../../lib/cn";
import { permissionPreview } from "../../lib/permission-preview";
import { useAgents } from "../../lib/stores/agents";
import { useSettings } from "../../lib/stores/settings";
import { ApprovalDetails } from "./ApprovalDetails";
import { checkApproval, reportApprovalError, useDashboardState } from "./dashboard-state";
import { Age, IconButton, ProviderIcon } from "./DashboardParts";
import type { ApprovalReview, QueueEntry, QuestionReview, ReviewChat } from "./review-queue";

const HARD_LIMITS = "Hard denials still apply.";
const OUTCOMES: Record<AgentPermissionDecision, string> = {
  once: "Allowed once",
  deny: "Denied",
  allowTurn: "Allowed for this turn",
  allowChat: "Allowed for this chat",
  alwaysProject: "Always allowed in this project",
  alwaysAny: "Always allowed everywhere",
  never: "Never allowed again",
};
const KINDS = {
  execute: { icon: SquareTerminal, title: "Run a command" },
  edit: { icon: FilePen, title: "Edit a file" },
  read: { icon: Eye, title: "Read files" },
  other: { icon: ShieldAlert, title: "Use a tool" },
} as const;

export type ReviewActions = {
  /** Why an answer has to wait, or `null`. A card that moved or got focus a moment ago was probably not the one meant. */
  blocked: (card: HTMLElement | null) => string | null;
  /** Runs an answer once, records what was chosen and moves focus on. */
  answer: (id: string, outcome: string, send: () => Promise<void>) => Promise<string | null>;
  openChat: (chat: ReviewChat) => void;
};

// A filter or tab switch can unmount a card before IPC returns.
const sending = new WeakSet<ApprovalReview["request"] | QuestionReview["request"]>();

function useAnswer(id: string, item: ApprovalReview | QuestionReview, actions: ReviewActions) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ text: string; failed: boolean } | null>(null);
  /** `sure` skips the check for choices made in a menu, which stays with its card. */
  const run = async (outcome: string, send: () => Promise<void>, sure = false) => {
    const state = useAgents.getState();
    const pending = item.kind === "approval" ? state.pendingPermissions : state.pendingQuestions;
    if (pending[item.id] !== item.request || sending.has(item.request)) return;
    const blocked = sure ? null : actions.blocked(document.getElementById(id));
    if (blocked) {
      setProblem({ text: blocked, failed: false });
      return;
    }
    sending.add(item.request);
    setBusy(true);
    setProblem(null);
    try {
      const failed = await actions.answer(item.id, outcome, send);
      if (failed) setProblem({ text: `Your answer was not sent. ${failed}`, failed: true });
    } finally {
      sending.delete(item.request);
      setBusy(false);
    }
  };
  return { busy, problem, run };
}

function Problem({ id, problem }: { id: string; problem: { text: string; failed: boolean } | null }) {
  return problem ? <p id={id} role="alert" className={cn("mt-2 text-xs [overflow-wrap:anywhere]", problem.failed ? "text-red-300" : "text-amber-200")}>{problem.text}</p> : null;
}

/** The chat a request came from. It opens that chat when there is one. */
function Source({ id, chat, onOpen }: { id: string; chat: ReviewChat; onOpen: (chat: ReviewChat) => void }) {
  const content = (
    <>
      {chat.agent ? <ProviderIcon id={`${id}-agent`} agent={chat.agent} /> : null}
      <span id={`${id}-title`} className="truncate text-zinc-300 group-hover:text-zinc-100">{chat.title}</span>
      <span id={`${id}-project`} className="min-w-12 shrink-[2] truncate text-zinc-500">{chat.projectName}</span>
    </>
  );
  if (!chat.projectId || !chat.agent || !chat.session) return <span id={id} className="flex min-w-0 max-w-full items-center gap-1.5 text-xs">{content}</span>;
  return (
    <button
      id={id}
      type="button"
      title={`Open "${chat.title}" (${chat.agentLabel}, ${chat.projectName})`}
      onClick={() => onOpen(chat)}
      className="group flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded text-xs focus-visible:outline-1 focus-visible:outline-sky-500"
    >
      {content}
      <ArrowUpRight id={`${id}-icon`} size={12} className="shrink-0 text-zinc-500 group-hover:text-zinc-200" />
    </button>
  );
}

/** The waiting time, or what was chosen once the request is answered. */
function CardStatus({ id, since, outcome }: { id: string; since: number; outcome: string | undefined }) {
  if (outcome === undefined) return <Age id={id} at={since} prefix="Waiting" className="ml-auto" />;
  const Icon = /^(Denied|Never)/.test(outcome) ? Ban : Check;
  return <p id={id} role="status" className="ml-auto flex min-w-0 items-center gap-1.5 text-xs font-medium text-zinc-200"><Icon id={`${id}-icon`} size={13} />{outcome}</p>;
}

type CardProps<T> = { id: string; item: T; outcome: string | undefined; tabbable: boolean; actions: ReviewActions };

/** An answered card keeps its size and only fades, so nothing below it moves. */
const cardClass = (gone: boolean) => cn(
  "px-4 pt-3 pb-3.5 outline-none focus-visible:ring-1 focus-visible:ring-sky-500 focus-visible:ring-inset",
  "[&>*]:motion-safe:transition-opacity", gone && "[&>*:not(header)]:opacity-40",
);

export function ApprovalCard({ id, item, outcome, tabbable, actions }: CardProps<ApprovalReview>) {
  const { request, chat } = item;
  const preview = useMemo(() => permissionPreview(request), [request]);
  const check = useDashboardState((state) => state.checks[item.id]);
  const model = useSettings((state) => state.agents.approvalAskModel?.trim() ?? "");
  const thinking = useSettings((state) => state.agents.approvalAskThinking ?? "");
  const { busy, problem, run } = useAnswer(id, item, actions);
  const [menu, setMenu] = useState<{ x: number; y: number; right: number } | null>(null);
  const [asking, setAsking] = useState(false);
  const closeMenu = useCallback(() => {
    setMenu(null);
    document.getElementById(`${id}-more`)?.focus({ preventScroll: true });
  }, [id]);
  const gone = outcome !== undefined;
  const kind = KINDS[preview.kind];
  const Icon = kind.icon;
  const title = request.source === "task" ? "Run a terminal task" : kind.title;
  const chatOwned = Boolean(request.project && request.agent && request.session);
  const decide = (decision: AgentPermissionDecision) => {
    if (gone) return;
    if (menu) closeMenu();
    void run(OUTCOMES[decision], () => useAgents.getState().respondPermission(request.turnId, request.requestId, decision !== "deny" && decision !== "never", decision), menu !== null);
  };
  return (
    <article
      id={id}
      data-review={item.id}
      role="group"
      aria-labelledby={`${id}-title`}
      aria-keyshortcuts="Control+Enter Control+Backspace"
      tabIndex={gone ? undefined : tabbable ? 0 : -1}
      inert={gone}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || asking || menu || (event.target as HTMLElement).closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]")) return;
        if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || !event.currentTarget.contains(event.target as Node)) return;
        if (event.key !== "Enter" && event.key !== "Backspace") return;
        event.preventDefault();
        event.stopPropagation();
        // Holding the keys must not answer the next request as well.
        if (!event.repeat) decide(event.key === "Enter" ? "once" : "deny");
      }}
      className={cardClass(gone)}
    >
      <header id={`${id}-header`} className="mb-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Icon id={`${id}-icon`} size={15} className="shrink-0 text-amber-300" />
        <h3 id={`${id}-title`} className="shrink-0 text-[13px] font-medium text-zinc-100">{title}</h3>
        <Source id={`${id}-source`} chat={chat} onOpen={actions.openChat} />
        <CardStatus id={`${id}-status`} since={item.since} outcome={outcome} />
      </header>
      <ApprovalDetails id={`${id}-details`} request={request} preview={preview} check={check} />
      <Problem id={`${id}-problem`} problem={problem} />
      <div id={`${id}-actions`} className="mt-3 flex flex-wrap items-center gap-2">
        <Button id={`${id}-allow`} size="sm" variant="primary" disabled={busy} title="Allow once (Ctrl+Enter)" onClick={() => decide("once")}>
          {busy ? <Loader2 id={`${id}-allow-busy`} size={13} className="motion-safe:animate-spin" /> : null}
          Allow once
        </Button>
        <Button id={`${id}-deny`} size="sm" disabled={busy} title="Deny (Ctrl+Backspace)" onClick={() => decide("deny")}>Deny</Button>
        <Button
          id={`${id}-check`}
          size="sm"
          variant="ghost"
          disabled={busy || check?.status === "busy"}
          title={model ? `Sends the request and the scripts it calls to ${model}. Nothing is run.` : "Choose a model to review this request"}
          onClick={() => {
            if (model) void checkApproval(request, preview.question, model, thinking);
            else setAsking(true);
          }}
        >
          <Sparkles id={`${id}-check-icon`} size={13} />
          {check?.status === "done" ? "Check again" : "Check with AI"}
        </Button>
        <IconButton
          id={`${id}-more`}
          label="More ways to answer"
          icon={MoreHorizontal}
          className="ml-auto"
          disabled={busy}
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu({ x: rect.right, y: rect.bottom + 4, right: rect.right });
          }}
        />
      </div>
      {menu && !gone ? (
        <ContextMenu id={`${id}-menu`} label="More ways to answer" x={menu.x} y={menu.y} anchorRight={menu.right} alignRight onClose={closeMenu}>
          {request.turnId ? <ContextMenuItem id={`${id}-menu-turn`} icon={<ShieldCheck id={`${id}-menu-turn-icon`} />} label="Allow everything in this turn" title={`Skips later approvals until this turn ends. ${HARD_LIMITS}`} onClick={() => decide("allowTurn")} /> : null}
          {chatOwned ? <ContextMenuItem id={`${id}-menu-chat`} icon={<ShieldCheck id={`${id}-menu-chat-icon`} />} label="Allow everything in this chat" title={`Skips later approvals in this chat. ${HARD_LIMITS}`} onClick={() => decide("allowChat")} /> : null}
          {request.turnId || chatOwned ? <ContextMenuSeparator id={`${id}-menu-separator`} /> : null}
          {request.project ? <ContextMenuItem id={`${id}-menu-project`} icon={<Check id={`${id}-menu-project-icon`} />} label="Always allow this in the project" onClick={() => decide("alwaysProject")} /> : null}
          <ContextMenuItem id={`${id}-menu-any`} icon={<Check id={`${id}-menu-any-icon`} />} label="Always allow this everywhere" onClick={() => decide("alwaysAny")} />
          <ContextMenuItem id={`${id}-menu-never`} icon={<Ban id={`${id}-menu-never-icon`} />} label="Never allow this" danger onClick={() => decide("never")} />
        </ContextMenu>
      ) : null}
      {asking && !gone ? (
        <AgentApprovalAsk id={`${id}-ask`} open project={request.project ?? ""} request={request} question={preview.question} onError={reportApprovalError} onClose={() => setAsking(false)} />
      ) : null}
    </article>
  );
}

export function QuestionCard({ id, item, outcome, tabbable, actions }: CardProps<QuestionReview>) {
  const { request, chat } = item;
  const { busy, problem, run } = useAnswer(id, item, actions);
  const gone = outcome !== undefined;
  return (
    <article id={id} data-review={item.id} aria-labelledby={`${id}-title`} inert={gone} className={cn(cardClass(gone), "has-[[role=group]:focus-visible]:ring-1 has-[[role=group]:focus-visible]:ring-sky-500 has-[[role=group]:focus-visible]:ring-inset")}>
      <header id={`${id}-header`} className="mb-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <MessageCircleQuestion id={`${id}-icon`} size={15} className="shrink-0 text-sky-300" />
        <h3 id={`${id}-title`} className="max-w-full truncate text-[13px] font-medium text-zinc-100">{request.title?.trim() || (request.questions.length > 1 ? `${request.questions.length} questions` : "Question")}</h3>
        <Source id={`${id}-source`} chat={chat} onOpen={actions.openChat} />
        <CardStatus id={`${id}-status`} since={item.since} outcome={outcome} />
      </header>
      <AgentQuestionCard
        embedded
        tabbable={tabbable && !gone}
        scope={id}
        request={request}
        submitting={busy || gone}
        onSubmit={(answers, note) => void run("Answered", () => useAgents.getState().respondQuestion(request.requestId, answers, false, note))}
        onSkip={() => void run("Skipped", () => useAgents.getState().respondQuestion(request.requestId, [], true))}
      />
      <Problem id={`${id}-problem`} problem={problem} />
    </article>
  );
}

export function ReviewCard({ id, entry, tabbable, actions }: { id: string; entry: QueueEntry; tabbable: boolean; actions: ReviewActions }) {
  const shared = { id, outcome: entry.goneAt === undefined ? undefined : entry.outcome ?? "No longer waiting", tabbable, actions };
  return entry.item.kind === "approval" ? <ApprovalCard {...shared} item={entry.item} /> : <QuestionCard {...shared} item={entry.item} />;
}
