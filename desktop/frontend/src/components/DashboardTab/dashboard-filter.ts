import { permissionPreview } from "../../lib/permission-preview";
import { cardWaiting, matchesQuery } from "./dashboard-cards";
import type { ReviewItem } from "./review-queue";
import type { Dashboard } from "./useDashboard";

export type DashboardFilter = "all" | "edited" | "attention";
export type Filters = { projectId: string | null; query: string; filter: DashboardFilter; provider?: string | null };
export const clearFilters: Filters = { projectId: null, query: "", filter: "all", provider: null };

function requestMatches(item: ReviewItem, needle: string) {
  const { chat } = item;
  if (matchesQuery(needle, chat.title, chat.projectName, chat.agentLabel, chat.agent, chat.project)) return true;
  if (item.kind === "question") {
    return matchesQuery(needle, item.request.title) || item.request.questions.some((question) =>
      matchesQuery(needle, question.question) || question.options.some((option) => matchesQuery(needle, option.label, option.description)));
  }
  const preview = permissionPreview(item.request);
  return matchesQuery(needle, preview.detail, preview.cwd, preview.reason, item.request.prompt);
}

/** Requests without a listed chat (including group chats and standalone tasks) still belong in the queue. */
export function filterDashboard(data: Pick<Dashboard, "reviews" | "cards" | "projects">, { projectId, query, filter, provider = null }: Filters) {
  const needle = query.trim().toLowerCase();
  const providerKey = provider?.trim().toLowerCase() || null;
  const edited = new Set(data.projects.filter((p) => p.git?.dirty).map((p) => p.id));
  const included = (id: string | null) => (!projectId || projectId === id) && (filter !== "edited" || (id && edited.has(id)));
  const matchesProvider = (agent: string | null | undefined) => !providerKey || (agent?.trim().toLowerCase() ?? "") === providerKey;
  const matches = (item: ReviewItem) => Boolean(included(item.chat.projectId) && matchesProvider(item.chat.agent) && requestMatches(item, needle));
  const reviews = data.reviews.filter(matches);
  const waiting = new Set(reviews.map((item) => item.id));
  const cards = data.cards.filter((card) => included(card.projectId)
    && matchesProvider(card.agent)
    && (filter !== "attention" || cardWaiting(card) || card.kind === "failure")
    && (card.reviewId && waiting.has(card.reviewId)
      || matchesQuery(needle, card.title, card.projectName, card.projectPath, card.agentLabel, card.agent, card.model, card.detail)));
  const withMatches = new Set([...cards.map((card) => card.projectId), ...reviews.map((item) => item.chat.projectId)]);
  const projects = data.projects.filter((project) => included(project.id)
    && (withMatches.has(project.id) || (filter !== "attention" && !providerKey && matchesQuery(needle, project.name, project.path))));
  return { cards, projects, reviews, matches };
}

export type FilteredDashboard = ReturnType<typeof filterDashboard>;
