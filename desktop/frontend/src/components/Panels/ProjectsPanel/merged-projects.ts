import type { Project } from "../../../../../types/git";
import type { ChatListItem } from "../../Agent/SavedTranscripts";
import { compareChatSessions, manualPositions, projectChatKey, type ChatOrderView } from "./project-chat-order";
import { fileName, projectKey } from "../../../lib/paths";

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export type MergeProjectSource = {
  project: Project;
  computerId: string;
  computerName: string;
  projectUuid?: string;
};

export type MergedProject<T extends MergeProjectSource> = {
  id: string;
  expandKey: string;
  name: string;
  lastOpenedAt: number;
  primary: T;
  localSource?: T;
  remoteSources: T[];
  sources: T[];
};

function normalizedId(value: string | undefined) {
  return value?.trim().toLowerCase() || "";
}

function normalizedProjectName(project: Project) {
  return (project.name || fileName(project.path)).trim().toLowerCase();
}

/** Combine matching projects across computers without collapsing distinct projects on the same computer. */
export function mergeProjectsByProject<T extends MergeProjectSource>(
  sources: readonly T[],
  compareProjects: (left: Project, right: Project) => number,
): MergedProject<T>[] {
  type Bucket = {
    uuids: Set<string>;
    names: Set<string>;
    computers: Set<string>;
    sources: T[];
  };
  const buckets: Bucket[] = [];
  for (const source of sources) {
    const uuid = normalizedId(source.projectUuid);
    const name = normalizedProjectName(source.project);
    let bucket = uuid
      ? buckets.find(item => !item.computers.has(source.computerId) && item.uuids.has(uuid))
      : undefined;
    if (!bucket && name) {
      bucket = buckets.find(item => !item.computers.has(source.computerId) && item.names.has(name));
    }
    if (!bucket) {
      bucket = { uuids: new Set(), names: new Set(), computers: new Set(), sources: [] };
      buckets.push(bucket);
    }
    bucket.computers.add(source.computerId);
    if (uuid) bucket.uuids.add(uuid);
    if (name) bucket.names.add(name);
    bucket.sources.push(source);
  }
  const merged: MergedProject<T>[] = buckets.map(bucket => {
    const localSource = bucket.sources.find(source => !source.computerId);
    const remoteSources = bucket.sources.filter(source => Boolean(source.computerId));
    const primary = localSource ?? bucket.sources[0];
    const name = primary.project.name || fileName(primary.project.path);
    const lastOpenedAt = bucket.sources.reduce((latest, source) => Math.max(latest, source.project.lastOpenedAt || 0), 0);
    return {
      id: primary.project.id,
      expandKey: projectKey(primary.project.path),
      name,
      lastOpenedAt,
      primary,
      localSource,
      remoteSources,
      sources: bucket.sources,
    };
  });
  merged.sort((left, right) => {
    const diff = compareProjects(
      { ...left.primary.project, name: left.name, lastOpenedAt: left.lastOpenedAt },
      { ...right.primary.project, name: right.name, lastOpenedAt: right.lastOpenedAt },
    );
    return diff || left.id.localeCompare(right.id);
  });
  return merged;
}

export type MergedChatItem = {
  agentName: string;
  session: ChatListItem;
  computerName: string;
  source: MergeProjectSource;
};

/** Order combined chats across computers using the same sort preferences as single-computer projects. */
export function orderMergedChats<T extends MergedChatItem>(
  items: readonly T[],
  view: ChatOrderView,
  rank: (item: T) => number,
  tabPosition: (item: T) => number,
  projectId: string,
) {
  const { agents, chatSort, runningFirst } = view;
  const manual = manualPositions(view, projectId);
  const position = (item: T) => chatSort === "tab" ? tabPosition(item)
    : manual.size ? manual.get(projectChatKey(item.source.project.id, item.agentName, item.session.name)) ?? manual.size : 0;
  const compare = (left: T, right: T) => {
    if (runningFirst) {
      const diff = rank(left) - rank(right);
      if (diff) return diff;
    }
    const diff = compareChatSessions(chatSort, left.session, right.session, position(left) - position(right));
    return diff || names.compare(left.computerName, right.computerName);
  };

  const groups = new Map<string, { name: string; items: T[] }>();
  const flatChats = [...items];
  if (agents === "flat") {
    flatChats.sort(compare);
  } else {
    for (const item of items) {
      const key = agents === "computer" ? item.source.computerId : item.agentName.toLowerCase();
      let group = groups.get(key);
      if (!group) {
        group = { name: agents === "computer" ? item.computerName : item.agentName, items: [] };
        groups.set(key, group);
      }
      group.items.push(item);
    }
    for (const group of groups.values()) group.items.sort(compare);
  }
  return {
    providerGroups: agents === "provider" ? [...groups.values()] : [],
    computerGroups: agents === "computer" ? [...groups.values()] : [],
    flatChats,
  };
}
