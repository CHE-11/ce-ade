import { AtSign, Folder, Library, ListTree, Loader2, MessageCircle } from "lucide-react";
import { useLayoutEffect, useMemo, useRef } from "react";
import type { MentionHit } from "../../../../types/workbench";
import { localScore, rankPaths, suggestFilters, type MentionFilter, type ParsedMention } from "../../lib/agent-mentions";
import { skillFolderMentions, skillMentionCommands, type SkillFolderMention, type SlashCommand } from "../../lib/agent-slash";
import { cn } from "../../lib/cn";
import { fileName } from "../../lib/paths";
import { useEditor } from "../../lib/stores/editor";
import { domId } from "../../lib/tree";
import { MENTION_LIMIT, useMentionSearch, type OpenMention } from "../../lib/use-mention-search";
import { FileIcon } from "../Editor/FileIcon";

export type MentionItem =
  | SkillFolderMention
  | { kind: "filter"; key: string; filter: MentionFilter }
  | { kind: "path"; key: string; hit: MentionHit }
  | { kind: "skill"; key: string; command: SlashCommand };

function openMentionItem(item: OpenMention): MentionItem {
  return pathItem({ path: item.path, score: 0, indices: [], folder: false });
}

function pathItem(hit: MentionHit): MentionItem {
  return { kind: "path", key: `${hit.folder ? "folder" : "file"}:${hit.path}`, hit };
}

export function useAgentMentionItems(project: string | null, mention: ParsedMention | null, visible: boolean, allSlashCommands: SlashCommand[]) {
  const { openMentions, openFiles, hits, searchKind, indexReady, indexForProject, multiProject } = useMentionSearch(project, mention, visible);
  const mentionItems = useComposerMentionItems(mention, allSlashCommands, hits, { openMentions, openFiles });
  const mentionIndexing = Boolean(mention && searchKind && !indexReady);
  const mentionLocal = Boolean(mention && !searchKind);
  return { mentionItems, mentionIndexing, mentionLocal, hits, indexForProject, multiProject };
}

/** Both composers rank the same rows. Only local chats can suggest the Controller's editor tabs and history. */
export function useComposerMentionItems(
  mention: ParsedMention | null,
  allSlashCommands: SlashCommand[],
  hits: MentionHit[],
  local?: Pick<ReturnType<typeof useMentionSearch>, "openMentions" | "openFiles">,
) {
  const openMentions = local?.openMentions;
  const openFiles = local?.openFiles;
  const mentionCommands = useMemo(() => skillMentionCommands(allSlashCommands), [allSlashCommands]);
  const skillFolders = useMemo(() => skillFolderMentions(mentionCommands), [mentionCommands]);
  return useMemo<MentionItem[]>(() => {
    if (!mention) return [];
    const filters: MentionItem[] = mention.filter ? [] : suggestFilters(mention.query)
      .filter(filter => !!openMentions || filter.id === "skill")
      .map((filter) => ({ kind: "filter", key: `filter:${filter.id}`, filter }));
    if (mention.filter === "open") return openMentions?.map(openMentionItem) ?? [];
    if (mention.filter === "recent") return openMentions ? rankPaths(useEditor.getState().recent, mention.query, MENTION_LIMIT).map(pathItem) : [];
    const skills: MentionItem[] = [];
    const otherSkills: MentionItem[] = [];
    if (!mention.filter || mention.filter === "skill") {
      const ranked: { command: SlashCommand; score: number }[] = [];
      for (const command of mentionCommands) {
        const score = Math.max(
          localScore(command.id, mention.query) ?? -1,
          localScore(command.label, mention.query) ?? -1,
          command.skillFolder ? (localScore(command.skillFolder, mention.query) ?? -1) : -1,
        );
        if (score >= 0) ranked.push({ command, score });
      }
      ranked.sort((left, right) => right.score - left.score);
      const prefix = mention.query.trim().toLowerCase();
      for (const { command } of ranked) {
        const startsWithQuery = prefix && (command.id.toLowerCase().startsWith(prefix) || command.label.toLowerCase().startsWith(prefix) || command.skillFolder?.toLowerCase().startsWith(prefix));
        const group = mention.filter === "skill" || startsWithQuery ? skills : otherSkills;
        group.push({ kind: "skill", key: `skill:${command.skillId ?? command.id}`, command });
      }
      const folders = skillFolders
        .map((folder) => ({ folder, score: localScore(folder.path, mention.query) ?? -1 }))
        .filter(({ score }) => score >= 0)
        .sort((a, b) => b.score - a.score)
        .map(({ folder }) => folder);
      if (mention.filter === "skill") return [...folders, ...skills];
      for (const folder of folders) {
        const group = prefix && folder.path.toLowerCase().includes(prefix) ? skills : otherSkills;
        group.push(folder);
      }
    }
    if (mention.filter) {
      const files = hits.filter((hit) => !hit.folder).map(pathItem);
      const folders = hits.filter((hit) => hit.folder).map(pathItem);
      return [...files, ...folders, ...filters];
    }
    const openItems = openMentions?.map(openMentionItem) ?? [];
    const files = hits.filter((hit) => !hit.folder && !openFiles?.has(hit.path)).map(pathItem);
    const folders = hits.filter((hit) => hit.folder).map(pathItem);
    return [...skills, ...openItems, ...files, ...folders, ...otherSkills, ...filters];
  }, [mention, hits, openMentions, openFiles, mentionCommands, skillFolders]);
}

const EMPTY_FILTER_LABEL: Partial<Record<MentionFilter["id"], string>> = {
  open: "No open files match",
  recent: "No recent files match",
  skill: "No skills match. Add one in the Skills panel.",
};

export function MentionPopover({
  id,
  optionId,
  indexing,
  error,
  filter,
  items,
  selected,
  onPick,
  onHover,
}: {
  id: string;
  optionId?: (index: number) => string;
  /** Shown below any filter suggestions while this project's file index is still walking. */
  indexing: string | null;
  error?: string;
  filter: MentionFilter | null;
  items: MentionItem[];
  selected: number;
  onPick: (item: MentionItem, descendFolder?: boolean) => void;
  onHover: (index: number) => void;
}) {
  const empty = filter ? EMPTY_FILTER_LABEL[filter.id] : undefined;
  const { popupRef, selectedRef } = useSuggestionScroll(selected, items, filter, indexing);

  return (
    <div id={id} ref={popupRef} className="absolute right-0 bottom-full left-0 z-30 mb-1 max-h-64 overflow-auto rounded-md border border-zinc-700 bg-zinc-900 shadow-2xl">
      {filter ? (
        <div id={`${id}-filter`} className="flex items-center gap-1.5 border-b border-zinc-800 px-2 py-1 text-[10px] tracking-wide text-zinc-500 uppercase">
          <span id={`${id}-filter-label`}>{filter.label}</span>
          <span id={`${id}-filter-token`} className="font-mono normal-case text-zinc-600">
            @{filter.aliases[0]}:
          </span>
        </div>
      ) : null}
      {items.length > 0 ? (
        <ul id={`${id}-list`} role="listbox" aria-label="Mentions" className="py-1">
          {items.map((item, index) => (
            <li
              id={optionId?.(index) ?? domId("agent-mention", item.key)}
              title={item.kind === "path" ? item.hit.path : undefined}
              ref={index === selected ? selectedRef : null}
              key={item.key}
              role="option"
              aria-selected={index === selected}
              onMouseDown={(event) => {
                event.preventDefault();
                // Click a folder to search inside it; Enter still selects the folder itself.
                onPick(item, item.kind === "path" && item.hit.folder);
              }}
              onMouseMove={() => onHover(index)}
              className={cn(
                "flex cursor-pointer items-center gap-2 px-2 py-1 text-xs",
                item.kind === "filter" && index > 0 && items[index - 1]?.kind !== "filter" && "mt-1 border-t border-zinc-800 pt-1.5",
                index === selected ? "bg-sky-500/20 text-zinc-100" : "text-zinc-300",
              )}
            >
              <MentionRow item={item} />
            </li>
          ))}
        </ul>
      ) : null}
      {indexing ? (
        <div id={`${id}-indexing`} className="flex items-center gap-2 px-2 py-2 text-xs text-zinc-400">
          <Loader2 id={`${id}-indexing-icon`} size={12} className="shrink-0 motion-safe:animate-spin" />
          <span id={`${id}-indexing-label`}>{indexing}</span>
        </div>
      ) : null}
      {error && <div id={`${id}-error`} role="status" className="px-2 py-2 text-xs text-amber-400">{error}</div>}
      {!indexing && items.length === 0 && empty ? (
        <div id={`${id}-empty`} className="px-2 py-2 text-xs text-zinc-500">
          {empty}
        </div>
      ) : null}
    </div>
  );
}

function MentionRow({ item }: { item: MentionItem }) {
  if (item.kind === "filter") {
    return (
      <>
        <AtSign id={domId("agent-mention-icon", item.key)} size={12} className="shrink-0 text-sky-300" />
        <span id={domId("agent-mention-name", item.key)} className="shrink-0 font-mono">
          @{item.filter.aliases[0]}:
        </span>
        <span id={domId("agent-mention-path", item.key)} className="min-w-0 flex-1 truncate text-zinc-500">
          {item.filter.hint}
        </span>
      </>
    );
  }
  if (item.kind === "skillFolder") {
    return (
      <>
        <Folder id={domId("agent-mention-icon", item.key)} size={12} className="shrink-0 text-violet-300" />
        <span id={domId("agent-mention-name", item.key)} className="truncate" title={item.path}>{item.path}</span>
        <span id={domId("agent-mention-path", item.key)} className="shrink-0 text-zinc-400">
          {{ project: "Project", library: "Every project" }[item.scope]} · Add {item.tokens.length} {item.tokens.length === 1 ? "skill" : "skills"}
        </span>
      </>
    );
  }
  if (item.kind === "skill") {
    return (
      <>
        <Library id={domId("agent-mention-icon", item.key)} size={12} className="shrink-0 text-violet-300" />
        <span id={domId("agent-mention-name", item.key)} className="shrink-0">
          {item.command.label}
        </span>
        <span id={domId("agent-mention-path", item.key)} className="truncate text-zinc-500">
          {item.command.hint}
        </span>
      </>
    );
  }
  const hit = item.hit;
  const name = fileName(hit.path);
  const nameOffset = Math.max(0, [...hit.path].length - [...name].length);
  return (
    <>
      <FileIcon id={domId("agent-mention-icon", item.key)} path={hit.path} folder={hit.folder} size={12} />
      <span id={domId("agent-mention-name", item.key)} className="shrink-0">
        <MarkedText id={domId("agent-mention-name-text", item.key)} text={name} indices={hit.indices} offset={nameOffset} />
        {hit.folder ? "/" : ""}
      </span>
      <span id={domId("agent-mention-path", item.key)} className="min-w-0 flex-1 truncate text-zinc-500">
        <MarkedText id={domId("agent-mention-path-text", item.key)} text={hit.folder ? `${hit.path}/` : hit.path} indices={hit.indices} offset={0} />
      </span>
    </>
  );
}

function MarkedText({ id, text, indices, offset }: { id: string; text: string; indices: number[]; offset: number }) {
  if (indices.length === 0) {
    return <span id={id}>{text}</span>;
  }
  const matched = new Set(indices);
  const chars = [...text];
  const parts: { text: string; hit: boolean }[] = [];
  chars.forEach((char, index) => {
    const hit = matched.has(offset + index);
    const last = parts[parts.length - 1];
    if (last && last.hit === hit) last.text += char;
    else parts.push({ text: char, hit });
  });
  return (
    <span id={id}>
      {parts.map((part, index) =>
        part.hit ? (
          <mark id={`${id}-hit-${index}`} key={`${id}-hit-${index}`} className="bg-transparent font-semibold text-sky-300">
            {part.text}
          </mark>
        ) : (
          <span id={`${id}-text-${index}`} key={`${id}-text-${index}`}>
            {part.text}
          </span>
        ),
      )}
    </span>
  );
}

export function useSuggestionScroll(selected: number, items: readonly unknown[], filter?: MentionFilter | null, indexing?: string | null) {
  const popupRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    const popup = popupRef.current;
    const row = selectedRef.current;
    if (!popup || !row) return;
    // The positioned popup is the row's offset parent, including any filter header.
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < popup.scrollTop) popup.scrollTop = selected === 0 ? 0 : top;
    else if (bottom > popup.scrollTop + popup.clientHeight) popup.scrollTop = bottom - popup.clientHeight;
  }, [selected, items, filter, indexing]);
  return { popupRef, selectedRef };
}

export function SlashPopover({ id, commands, selected, onPick, onHover }: {
  id: string;
  commands: SlashCommand[];
  selected: number;
  onPick: (command: SlashCommand) => void;
  onHover: (index: number) => void;
}) {
  const { popupRef, selectedRef } = useSuggestionScroll(selected, commands);
  return (
    <div id={id} ref={popupRef} className="absolute right-0 bottom-full left-0 z-20 mb-1 max-h-56 overflow-auto rounded-md border border-zinc-700 bg-zinc-900 shadow-2xl">
      <ul id={`${id}-list`} role="listbox" className="py-1">
        {commands.map((command, index) => {
          const key = command.skillId ?? command.id;
          const active = index === selected % commands.length;
          return (
            <li
              id={domId("agent-slash", key)}
              ref={active ? selectedRef : null}
              key={key}
              role="option"
              aria-selected={active}
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(command);
              }}
              onMouseMove={() => onHover(index)}
              className={cn("flex cursor-pointer items-center gap-2 px-2 py-1 text-xs", active ? "bg-sky-500/20 text-zinc-100" : "text-zinc-300")}
            >
              <SlashGlyph id={domId("agent-slash-icon", key)} command={command} />
              <span id={domId("agent-slash-command", key)} className="shrink-0 font-mono">
                /{command.id}
              </span>
              <span id={domId("agent-slash-hint", key)} className="truncate text-zinc-500">
                {command.hint}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SlashGlyph({ id, command }: { id: string; command: SlashCommand }) {
  const props = { id, size: 12 };
  if (command.kind === "skill") return <Library {...props} />;
  if (command.id === "ask") return <MessageCircle {...props} />;
  return <ListTree {...props} />;
}
