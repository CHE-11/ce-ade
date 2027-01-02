import { useConnect } from "@/lib/stores/connect";
import type { FirstTurn } from "@/lib/connect/host-composer";
import { useComputerLink, useComputers, type Computer } from "@/lib/connect/computers";
import { usePictures } from "@/lib/connect/pictures";
import type { RemoteDraft } from "@/lib/connect/remote-mentions";
import { create } from "zustand";
import type { Catalog, Chat } from "../../../../../../companion/src/lib/daemon";
import { attentionStatus } from "../../../../../../companion/src/lib/catalog";
import type { Project } from "../../../../../types/git";
import { activityKey, chatStatus, outcomeOf, type AgentActivity, type TurnRecord } from "@/lib/agent-activity";
import { checkoutMarks, type CheckoutMark } from "@/lib/chat-checkouts";
import { NEW_AGENT_CONVERSATION } from "@/lib/agent-summary";
import { fileName, projectKey } from "@/lib/paths";
import { orderProjectChats } from "./project-chat-order";
import type { ProjectsTreeView } from "./projects-tree-view";
import type { useProjectChats } from "./useProjectChats";

type Tree = ReturnType<typeof useProjectChats>;

// The editor owns the live session. Projects gets only its public catalog and
// scoped commands. A late update from another computer cannot become local data.
export type HostProjects = {
  host: string;
  catalog?: Catalog;
  workspace?: string;
  selected: string;
  tabs: string[];
  files: boolean;
  canActivate: boolean;
  canCreate: boolean;
  browsing: boolean;
  loading: boolean;
  offset: number;
  page: (offset: number) => void;
  refresh: () => void;
  activate: (workspace: string, files?: boolean) => void;
  review: (workspace: string) => void;
  start: (workspace: string, agent?: string, first?: FirstTurn) => void;
  open: (chat: Chat) => void;
  archive?: (chat: string) => Promise<void>;
  closeArchived?: (chat: string) => void;
};

type Navigation = { host: string; session: Computer["session"]; run: (source: HostProjects) => void };
type Seen = ReadonlyMap<string, string>;
export const useHostProjects = create<{
  source?: HostProjects; pending?: Navigation; archiving: ReadonlySet<string>; seen: Seen;
}>(() => ({ archiving: new Set(), seen: new Map() }));

// The Agent clears the live turn ID on completion. Its saved timestamp identifies
// the reply that this Controller viewed, even across catalog refreshes and tab switches.
export function markHostSeen(host: string, chat: Chat) {
  if (chat.running || chat.waiting || chat.outcome !== "done") return;
  const key = JSON.stringify([host, chat.id]);
  const { seen } = useHostProjects.getState();
  if (seen.get(key) !== chat.updated) useHostProjects.setState({ seen: new Map(seen).set(key, chat.updated) });
}

// A background computer has no mounted editor, but its tabs and drafts survive.
export type OpenChat = Pick<Chat, "id" | "title" | "workspace" | "provider">;
export const selections = new Map<string, { tabs: OpenChat[]; chat: string; workspace: string; provider: string }>();
const unsent = new Map<string, Map<string, RemoteDraft>>();
export function draftsOf(computer: string) {
  const drafts = unsent.get(computer) ?? new Map<string, RemoteDraft>();
  unsent.set(computer, drafts);
  return drafts;
}

export function hostArchive(host: string, session: Computer["session"], catalog?: Catalog): HostProjects["archive"] {
  if (!session?.online || !catalog?.archive) return;
  return async chat => {
    const computer = useComputers.getState()[host];
    const row = computer?.catalog?.chats.find(item => item.id === chat);
    if (computer?.session !== session || !computer.catalog?.archive || !row) throw Error("Refresh the shared chats and try again.");
    if (row.running || row.waiting) throw Error("Wait for the current turn to finish before archiving.");
    const key = JSON.stringify([host, chat]);
    if (unsent.get(host)?.get(chat)?.text.trim() || usePictures.getState()[key]?.length) {
      throw Error("Send or clear the unsent message and attachments before archiving this chat.");
    }
    const { archiving } = useHostProjects.getState();
    if (archiving.has(key)) return;
    useHostProjects.setState({ archiving: new Set(archiving).add(key) });
    try {
      const result = await session.client.call("archive", { chat });
      if (!result.archived) throw Error("Could not archive the chat. Refresh and try again.");
      // Use the current selection, not the one from when the request started.
      const { source, seen } = useHostProjects.getState();
      if (seen.has(key)) {
        const remaining = new Map(seen);
        remaining.delete(key);
        useHostProjects.setState({ seen: remaining });
      }
      if (source?.host === host) source.closeArchived?.(chat);
      else {
        const saved = selections.get(host);
        if (saved) {
          saved.tabs = saved.tabs.filter(tab => tab.id !== chat);
          if (saved.chat === chat) saved.chat = saved.tabs.at(-1)?.id ?? "";
        }
      }
    } finally {
      const remaining = new Set(useHostProjects.getState().archiving);
      remaining.delete(key);
      useHostProjects.setState({ archiving: remaining });
      useComputers.getState()[host]?.refresh();
    }
  };
}

// Mounting the destination editor can take a render. Only that editor may
// handle this click, and only while its original connection is still live.
useConnect.subscribe(state => {
  const pending = useHostProjects.getState().pending;
  if (pending && pending.host !== state.remote) useHostProjects.setState({ pending: undefined });
});

export function WatchProjects({ host }: { host: string }) {
  useComputerLink(host, true);
  return null;
}

export function backgroundProjects(host: string, computer?: Computer): HostProjects {
  const { catalog, session } = computer ?? {};
  function navigate(run: Navigation["run"]) {
    if (!session?.online) return;
    useHostProjects.setState({ pending: { host, session, run } });
    useConnect.setState({ remote: host });
  }
  return {
    host, catalog, selected: "", tabs: [], browsing: false,
    files: catalog?.files === "read" || catalog?.files === "write",
    canActivate: !!session?.online,
    canCreate: !!session?.online && !!catalog?.providers.length,
    loading: !!computer?.loading, offset: computer?.offset ?? 0,
    page: offset => computer?.page(offset), refresh: () => computer?.refresh(),
    activate: (id, files) => navigate(source => source.activate(id, files)),
    review: id => navigate(source => source.review(id)),
    start: (id, agent, first) => navigate(source => source.start(id, agent, first)),
    open: row => navigate(source => source.open(row)),
    archive: hostArchive(host, session, catalog),
  };
}

function hostActivity(chat: Chat): AgentActivity | null {
  if (chat.waiting) return { kind: "attention", label: "Needs attention", detail: null };
  if (chat.running) return { kind: "running", label: "Running", detail: null };
  switch (chat.outcome) {
    case "done": case "cancelled": case "error": case "timeout":
    case "usage": case "noSession": case "permissionDenied":
      return outcomeOf(chat.outcome, null);
    case "failed": return { kind: "failure", label: "Failed", detail: null };
    default: return null;
  }
}

export function hostTurnRecord(host: string, chat: Chat, seen: Seen): TurnRecord | undefined {
  const activity = hostActivity(chat);
  if (!activity) return;
  return { activity, seen: activity.kind !== "done" || seen.get(JSON.stringify([host, chat.id])) === chat.updated };
}

export function hostChatTitle(title: string) {
  return !title.trim() || title === "New chat" ? NEW_AGENT_CONVERSATION : title;
}

/** Feed the normal tree, including its ordering, provider groups and Focus
 * list. Use opaque keys instead of passing Agent paths to Controller services. */
export function hostProjectTree(host: string, source: HostProjects | undefined, view: ProjectsTreeView, compare: Tree["compareProjects"], seen: Seen) {
  const catalog = source?.catalog;
  const spaces = catalog?.workspaces ?? [];
  const ordered: Project[] = [];
  const chats: Tree["chats"] = {};
  const activity: Record<string, TurnRecord> = {};
  const approvals: string[] = [], questions: string[] = [];
  const attentionIds = view.needsAttentionOnly ? new Set<string>() : null;
  const checkouts = new Map<string, Parameters<typeof checkoutMarks>[0]>();
  const paths = new Map<string, string>();
  const rows = new Map(catalog?.chats.map(row => [row.id, row]));
  const active = spaces.find(space => space.id === source?.workspace);
  const projectId = (id: string) => `host/${host}/${id}`;
  const mainId = active && spaces[active.main]?.id;
  const activeId = mainId ? projectId(mainId) : null;
  const workspaceIds = new Map<string, string>();
  const projectUuids = new Map<string, string>();
  const tabs = (source?.tabs ?? []).flatMap(session => {
    const agent = rows.get(session)?.provider;
    return agent ? [{ agent, session }] : [];
  });

  spaces.forEach((space, index) => {
    if (space.main !== index) return;
    const path = projectId(space.id);
    workspaceIds.set(path, space.id);
    if (space.project) projectUuids.set(path, space.project);
    const label = catalog?.projects[index] ?? space.name;
    paths.set(path, label);
    ordered.push({ id: path, path, name: fileName(label) || space.name, paths: [], localPath: false, pinned: false, lastOpenedAt: 0 });
    chats[projectKey(path)] = { agents: [], loading: false, error: null };
  });
  const byId = new Map(ordered.map(project => [project.id, project]));
  for (const row of rows.values()) {
    const space = spaces[row.project];
    const main = space && spaces[space.main];
    if (!main || (row.workspace && row.workspace !== space.id)) continue;
    const project = byId.get(projectId(main.id));
    if (!project) continue;
    const path = project.path;
    project.lastOpenedAt = Math.max(project.lastOpenedAt, Date.parse(row.updated) || 0);
    const entry = chats[projectKey(path)];
    if (!entry) continue;
    let group = entry.agents.find(item => item.name === row.provider);
    if (!group) {
      group = { name: row.provider, sessions: [], error: null };
      entry.agents.push(group);
    }
    group.sessions.push({ name: row.id, recordId: row.id, cwd: space.id, title: hostChatTitle(row.title),
      lastUsedAt: row.updated, closed: false, requestSummary: null });
    const key = activityKey(path, row.provider, row.id);
    const places = checkouts.get(path) ?? [];
    places.push({ key, checkout: { root: space.id, worktree: space.managed ? space.name : null, branch: space.branch ?? "" } });
    checkouts.set(path, places);
    const record = hostTurnRecord(host, row, seen);
    if (record) activity[key] = record;
    if (row.requests.some(request => request.kind === "permission")) approvals.push(key);
    if (row.requests.some(request => request.kind === "question")) questions.push(key);
    if (attentionIds && attentionStatus(chatStatus(record, undefined, false)?.kind)) attentionIds.add(project.id);
  }
  ordered.sort(compare);
  const marks = new Map<string, CheckoutMark>([...checkouts.values()].flatMap(places => [...checkoutMarks(places)]));
  const statusFor: Tree["statusFor"] = (path, agent, session) =>
    chatStatus(activity[activityKey(path, agent, session.name)], undefined, false);
  const displayedChats: Tree["displayedChats"] = project => orderProjectChats(
    chats[projectKey(project.path)].agents.map(group => ({ ...group, sessions: [...group.sessions] })), view,
    (agent, session) => statusFor(project.path, agent, session)?.kind === "running" ? 0 : 1, tabs, project.id);
  const openChat: Tree["openChat"] = async (_project, _agent, id) => {
    const chat = rows.get(id);
    if (!chat || !source) return;
    source.open(chat);
    return true as const;
  };
  return {
    workspaceIds, projectUuids, paths, marks, rows, projects: ordered, ordered, chats, activeId, activity, approvals, questions, attentionIds,
    visibleProjects: attentionIds ? ordered.filter(project => attentionIds.has(project.id)) : ordered,
    statusFor, displayedChats, openChat, plans: new Set<string>(), turns: {}, liveRunning: new Set<string>(),
    liveProject: null, agentNames: catalog?.providers ?? [],
  };
}
