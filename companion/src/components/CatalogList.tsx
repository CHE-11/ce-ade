import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { beginArchivePress } from "../lib/archive-swipe";
import {
  ArrowDownWideNarrow,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  ClipboardList,
  CloudOff,
  Folder,
  GitFork,
  List,
  ListFilter,
  ListTree,
  LoaderCircle,
  MessageCircleQuestion,
  MessageSquarePlus,
  Monitor,
  MonitorSmartphone,
  Plus,
  Search,
  Send,
  ShieldCheck,
  ShieldQuestion,
  Square,
  Archive,
  X,
  ChevronsUpDown,
  ChevronsDownUp,
  type LucideIcon,
} from "lucide-react";
import { failed, unreadCompletion, type Access } from "../lib/catalog";
import {
  blank,
  preferences,
  section,
  sections,
  sorts,
  type Entry,
  type Model,
} from "../lib/list-filters";
import { Combobox, showPanel } from "./Combobox";

export function useListing(identity: string, attention: boolean) {
  const storage = "companion.list." + identity + "." + Number(attention);
  const [filters, set] = useState(blank);
  const [view, save] = useState(() => {
    try {
      return preferences(localStorage.getItem(storage), attention);
    } catch {
      return preferences(null, attention);
    }
  });
  function update(change: Partial<typeof view>) {
    const next = { ...view, ...change };
    save(next);
    try {
      localStorage.setItem(storage, JSON.stringify(next));
    } catch {
      /* Session only. */
    }
  }
  return { filters, set, view, update, attention };
}

const permissions = [
  ["create", "Create", MessageSquarePlus, "Create conversations"],
  ["send", "Send", Send, "Send messages"],
  ["decide", "Decide", ShieldCheck, "Answer questions and review requests"],
  ["stop", "Stop", Square, "Stop running agents"],
  ["archive", "Archive", Archive, "Archive chats"],
] as const;

export function DesktopField({
  items,
  value,
  choose,
  access,
  multiple,
}: {
  items: { id: string; name: string; status: string }[];
  value: string;
  choose: (id: string) => void;
  access?: Access;
  multiple: boolean;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const allowed = permissions.filter(([key]) => access?.[key] === true);
  const summary = multiple
    ? "Varies by desktop"
    : !access
      ? "Permissions unavailable"
      : allowed.map(([, label]) => label).join(", ") || "Read only";
  const options = items.map((i) => ({
    value: i.id,
    label: i.name,
    detail: i.status,
    icon: !i.id ? <MonitorSmartphone size={16} /> : i.status === "Connected" ? <Monitor size={16} /> : <CloudOff size={16} />,
  }));
  return (
    <div className="desktopField">
      <Combobox
        label="Desktop"
        value={value}
        options={options}
        onChange={choose}
        allowReselect={items.some(i => (!value || i.id === value) && (i.status === "Connect" || i.status === "Disconnected"))}
        details={!value}
        fallback={value ? "Desktop disconnected" : "No desktops"}
      />
      <button
        className="grants"
        aria-label={"Permissions · " + summary}
        title={summary}
        onClick={(e) => showPanel(panel.current!, e.currentTarget)}
      >
        {allowed.length ? (
          allowed.map(([key, label, Icon]) => (
            <span key={key}>
              <Icon size={15} />
              <span>{label}</span>
            </span>
          ))
        ) : (
          <>
            <ShieldCheck size={16} />
            <span>{summary}</span>
          </>
        )}
      </button>
      <dialog
        ref={panel}
        className="pickerPanel"
        aria-label="Desktop permissions"
        onClick={(e) => {
          if (e.target === e.currentTarget) panel.current?.close();
        }}
      >
        <div className="panelBody">
          <strong>Desktop permissions</strong>
          {allowed.map(([key, , Icon, text]) => (
            <p key={key}>
              <Icon size={16} /> {text}
            </p>
          ))}
          {!allowed.length && <p>{summary}</p>}
          <button onClick={() => panel.current?.close()}>Close</button>
        </div>
      </dialog>
    </div>
  );
}

const states: Record<string, [LucideIcon, string]> = {
  running: [LoaderCircle, "Running"],
  failure: [CircleAlert, "Failed"],
  done: [CircleCheck, "Completed"],
  cancelled: [CircleSlash, "Cancelled"],
  idle: [Circle, "Idle"],
  attention: [CircleAlert, "Waiting"],
  unread: [CircleCheck, "Unread completion"],
  approval: [ShieldQuestion, "Approval required"],
  question: [MessageCircleQuestion, "Question pending"],
  plan: [ClipboardList, "Plan review"],
  tree: [GitFork, "Available worktrees"],
  activeTree: [GitFork, "Using worktree"],
};
function Signal({ kind, count, detail }: { kind: string; count?: number; detail?: string }) {
  const [Icon, name] = Object.hasOwn(states, kind) ? states[kind] : [Circle, kind || "Unknown"];
  const text = [name, count, detail].filter(Boolean).join(" · ");
  return (
    <i className="signal" data-kind={kind} role="img" aria-label={text} title={text}>
      <Icon size={16} />
      {count}
    </i>
  );
}
function age(now: number, updated: number) {
  const minutes = Math.floor((now - updated) / 60000);
  return minutes < 1
    ? "Now"
    : minutes < 60
      ? minutes + "m"
      : minutes < 1440
        ? Math.floor(minutes / 60) + "h"
        : Math.floor(minutes / 1440) + "d";
}
function ChatRow({ entry, open, now, archive }: {
  entry: Entry; open: () => void; now: number; archive?: () => void;
}) {
  const { chat: c, desktop: d } = entry;
  const press = useRef<ReturnType<typeof beginArchivePress> | null>(null);
  const suppressClick = useRef(false);
  // WebKit may deliver a plain MouseEvent after the hold opened the dialog.
  const suppressMenuUntil = useRef(0);
  const currentArchive = useRef(archive);
  const [ready, setReady] = useState(false);
  const canArchive = !!archive;
  useLayoutEffect(() => {
    currentArchive.current = archive;
  }, [archive]);
  useLayoutEffect(() => () => {
    if (press.current) cancelPress(press.current);
  }, [canArchive, c.segment]);
  function cancelPress(event: { pointerId: number }) {
    if (press.current?.pointerId !== event.pointerId) return;
    press.current.cancel();
    press.current = null;
    setReady(false);
  }
  const kinds = [...new Set(c.actions.map((a) => a.kind))];
  const context = [
    c.actions[0]?.title,
    d.data.projects.find((p) => p.id === c.project)?.name,
    d.device,
    c.agent,
    c.worktree,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button className="chatRow result" title={c.title + " · " + context}
      style={archive ? {
        touchAction: "pan-y pinch-zoom",
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
      } : undefined}
      onContextMenu={(event) => {
        const native = event.nativeEvent;
        if (press.current || Date.now() < suppressMenuUntil.current ||
            (archive && "pointerType" in native && native.pointerType === "touch")) {
          event.preventDefault();
        }
      }}
      data-on={ready && !!archive}
      onPointerDown={(event) => {
        if (!event.isPrimary) return;
        suppressMenuUntil.current = 0;
        if (event.button !== 0) return;
        suppressClick.current = false;
        if (!archive) return;
        const { pointerId, clientX, clientY, pointerType } = event;
        try {
          event.currentTarget.setPointerCapture(pointerId);
        } catch {
          /* Synthetic pointer events may not have an active pointer ID. */
        }
        press.current?.cancel();
        press.current = beginArchivePress({ pointerId, clientX, clientY }, () => {
          press.current = null;
          suppressClick.current = true;
          if (pointerType === "touch") suppressMenuUntil.current = Date.now() + 1000;
          currentArchive.current?.();
        });
      }}
      onPointerMove={(event) => {
        if (press.current?.pointerId !== event.pointerId) return;
        const gesture = press.current.move(event);
        if (gesture !== "tap") suppressClick.current = true;
        setReady(gesture === "archive");
      }}
      onPointerCancel={cancelPress}
      onLostPointerCapture={(event) => {
        if (event.target === event.currentTarget) cancelPress(event);
      }}
      onPointerUp={(event) => {
        if (press.current?.pointerId !== event.pointerId) return;
        const gesture = press.current.move(event);
        cancelPress(event);
        if (gesture !== "tap") suppressClick.current = true;
        if (gesture === "archive") archive?.();
      }}
      onClick={(event) => {
        if (!event.detail || !suppressClick.current) open();
      }}
    >
      {kinds.map((kind) => (
        <Signal key={kind} kind={kind} />
      ))}
      {(!kinds.length || failed(c) || c.status === "running") && (
        <Signal kind={failed(c) ? "failure" : unreadCompletion(c) ? "unread" : c.status} />
      )}
      <span>
        {c.title || "Untitled conversation"}
        <small>{context}</small>
      </span>
      {c.worktree && <Signal kind="activeTree" detail={c.worktree} />}
      {ready && archive ? <><Archive size={16} /> Archive</> :
        !!c.updated && <time title={new Date(c.updated).toLocaleString()}>{age(now, c.updated)}</time>}
    </button>
  );
}

const options = (values: string[]) =>
  values.map((value) => ({ value, label: states[value]?.[1] ?? value }));
export function CatalogList({
  listing,
  model,
  desktop,
  create,
  open,
  archiveAction,
  empty,
  now,
}: {
  listing: ReturnType<typeof useListing>;
  model: Model;
  desktop: ReactNode;
  create: (id: string) => void;
  open: (id: string) => void;
  archiveAction: (entry: Entry) => (() => void) | undefined;
  empty: string;
  now: number;
}) {
  const { filters: f, set, view, update, attention } = listing;
  const { groups, projects, matching, currentProject, needle } = model;
  const [expanded, toggle] = useState<Record<string, boolean>>({});
  const [duringSearch, temporary] = useState<Record<string, boolean>>({});
  const disclosure = needle ? duringSearch : expanded;
  const change = needle ? temporary : toggle;
  const isOpen = (key: string) => disclosure[key] ?? !!needle;
  const allOpen = groups.every((p) => isOpen(p.key));
  const panel = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const multiple = new Set(projects.map((p) => p.desktop.device)).size > 1;
  const agents = [
    ...new Set(projects.flatMap((p) => p.project.agents).concat(model.entries.map((e) => e.chat.agent))),
  ].sort();
  const fields = [
    [
      "status",
      "Status",
      options(
        attention
          ? ["attention", "failure", "unread"]
          : ["running", "failure", "attention", "unread", "done", "cancelled", "idle"],
      ),
    ],
    ["tree", "Worktree", options(["Has worktrees", "Using a worktree"])],
    ["agent", "Agent", agents.map((value) => ({ value, label: value }))],
    ["activity", "Activity", options(["Today", "Last 7 days", "Last 30 days"])],
    ["action", "Request", options(["approval", "question", "plan"])],
  ] as const;
  const active = fields.filter(([key]) => f[key]);
  const count = active.length;
  const row = (e: Entry) => (
    <ChatRow key={e.key} entry={e} open={() => open(e.key)} now={now} archive={archiveAction(e)} />
  );
  const placeholder = attention ? "Search attention items" : "Search projects and chats";
  function query(value: string) {
    set({ ...f, query: value });
    temporary({});
  }
  function clear() {
    set({ ...blank, query: f.query, project: currentProject });
  }
  return (
    <div className="catalog">
      {desktop}
      <Combobox
        label="Filter by project"
        icon={<Folder size={16} />}
        value={currentProject}
        onChange={(project) => set({ ...f, project })}
        options={[
          { value: "", label: "All projects" },
          ...projects.map((p) => ({
            value: p.key,
            label: p.project.name + (multiple ? " · " + p.desktop.device : ""),
          })),
        ]}
      />
      <div className="search">
        <Search size={16} />
        <input
          id={attention ? "attention-search" : "project-search"}
          ref={search}
          type="search"
          placeholder={placeholder}
          aria-label={placeholder}
          value={f.query}
          onChange={(e) => query(e.target.value)}
        />
        {f.query && (
          <button
            aria-label="Clear search"
            onClick={() => {
              query("");
              search.current?.focus();
            }}
          >
            <X size={16} />
          </button>
        )}
      </div>
      <div className="listTools">
        <button
          aria-label="Filters"
          title="Filters"
          data-on={!!count}
          onClick={(e) => showPanel(panel.current!, e.currentTarget)}
        >
          <ListFilter size={17} />
          <span>Filters</span>
          {count || null}
        </button>
        <Combobox
          label="Sort by"
          value={view.sort}
          icon={<ArrowDownWideNarrow size={15} />}
          options={options(sorts)}
          onChange={(sort) => update({ sort })}
        />
        {!attention && !view.compact && !!groups.length && (
          <button
            title={allOpen ? "Collapse all" : "Expand all"}
            aria-label={allOpen ? "Collapse all" : "Expand all"}
            onClick={() =>
              change({ ...disclosure, ...Object.fromEntries(groups.map((p) => [p.key, !allOpen])) })
            }
          >
            {allOpen ? <ChevronsDownUp size={16} /> : <ChevronsUpDown size={16} />}
          </button>
        )}
        <button
          title="Grouped"
          aria-label="Grouped"
          aria-pressed={!view.compact}
          onClick={() => update({ compact: false })}
        >
          <ListTree size={17} />
        </button>
        <button
          title="Compact list"
          aria-label="Compact list"
          aria-pressed={view.compact}
          onClick={() => update({ compact: true })}
        >
          <List size={17} />
        </button>
      </div>
      <dialog
        className="pickerPanel filtersPanel"
        ref={panel}
        aria-label="Filters"
        onClick={(e) => {
          if (e.target === e.currentTarget) panel.current?.close();
        }}
      >
        <div className="panelBody">
          {fields.map(([key, label, items]) => (
            <Combobox
              key={key}
              label={label}
              value={f[key]}
              options={[{ value: "", label: label + " · Any" }, ...items]}
              onChange={(value) => set({ ...f, [key]: value })}
            />
          ))}
          <div className="panelActions">
            <button onClick={clear}>Clear filters</button>
            <button className="primary" onClick={() => panel.current?.close()}>
              Done
            </button>
          </div>
        </div>
      </dialog>
      {!!count && (
        <div className="chips">
          {active.map(([key, , items]) => (
            <button key={key} onClick={() => set({ ...f, [key]: "" })}>
              {items.find((o) => o.value === f[key])?.label ?? f[key]}
              <X size={13} />
            </button>
          ))}
          <button onClick={clear}>Clear filters</button>
        </div>
      )}
      {!(view.compact || attention ? matching : groups).length ? (
        <div className="listEmpty">
          {empty || (attention ? "No matching attention items." : "No matching projects or chats.")}
          {count || needle || currentProject ? (
            <button onClick={() => set(blank)}>Reset search and filters</button>
          ) : (
            !attention &&
            view.compact && <button onClick={() => update({ compact: false })}>Show projects</button>
          )}
        </div>
      ) : view.compact ? (
        matching.map(row)
      ) : attention ? (
        sections.map((name) => {
          const rows = matching.filter((e) => section(e.chat) === name);
          return rows.length ? (
            <div key={name}>
              <h2>
                {name} · {rows.length}
              </h2>
              {rows.map(row)}
            </div>
          ) : null;
        })
      ) : (
        groups.map(({ key, desktop: d, project: p, rows, waiting, failures, running }) => {
          return (
            <div className="cluster" key={key}>
              <div className="clusterHead">
                <button
                  className="disclose"
                  aria-expanded={isOpen(key)}
                  title={p.name + " · " + d.device}
                  onClick={() => change({ ...disclosure, [key]: !isOpen(key) })}
                >
                  <ChevronRight size={15} />
                  <span>
                    {p.name}
                    <small>
                      <span className="clusterMeta">
                        {multiple && d.device + " · "}
                        {rows.length} {rows.length === 1 ? "chat" : "chats"}
                      </span>
                      {!!p.worktrees?.length && <Signal kind="tree" count={p.worktrees.length} />}
                    </small>
                  </span>
                  {(!!running || !!waiting || !!failures) && (
                    <span className="clusterSignals">
                      {!!running && <Signal kind="running" count={running} />}
                      {!!waiting && <Signal kind="attention" count={waiting} />}
                      {!!failures && <Signal kind="failure" count={failures} />}
                    </span>
                  )}
                </button>
                {d.data.access.create && d.data.access.send && !!p.agents.length && (
                  <button
                    title={"New chat in " + p.name}
                    aria-label={"New chat in " + p.name}
                    onClick={() => create(key)}
                  >
                    <Plus size={17} />
                  </button>
                )}
              </div>
              {isOpen(key) && (
                <div className="nested">{rows.length ? rows.map(row) : <p>No chats yet</p>}</div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
