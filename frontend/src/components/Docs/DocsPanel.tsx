import { ArrowLeft, Search, X } from "lucide-react";
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import type { DocsSection } from "@/lib/stores/editor";
import { DOC_PAGES, type DocHeading, type DocPage } from "./catalog";
import { openAppLink } from "@/lib/open-link";
import { DocsMarkdown } from "./DocsMarkdown";
import { DocsSearchResults } from "./DocsSearchResults";
import { searchDocs } from "./docs-search";

type Props = {
  initialTab?: DocsSection;
};

type ScrollTarget = {
  docId: string;
  heading: string | null;
  nonce: number;
};

type OutlineGroup = {
  heading: DocHeading;
  children: DocHeading[];
};

export function DocsPanel({ initialTab = "home" }: Props) {
  const pages = DOC_PAGES;
  const [docId, setDocId] = useState(pages[0]?.id ?? "");
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  const [scrollTarget, setScrollTarget] = useState<ScrollTarget | null>(null);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [searchReturn, setSearchReturn] = useState<string | null>(null);
  const readerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const spyLock = useRef(0);
  const doc = pages.find((page) => page.id === docId) ?? pages[0];
  const isSearching = deferredQuery.trim().length > 0;
  const searchMatches = useMemo(() => (isSearching ? searchDocs(pages, deferredQuery) : []), [isSearching, pages, deferredQuery]);

  const open = (id: string, heading: string | null) => {
    if (!pages.some((page) => page.id === id)) return;
    spyLock.current = performance.now() + 700;
    setDocId(id);
    setActiveHeading(heading);
    setScrollTarget({ docId: id, heading, nonce: performance.now() });
  };

  const openFromSearch = (id: string, heading: string | null) => {
    setSearchReturn(query);
    setQuery("");
    open(id, heading);
  };

  useLayoutEffect(() => {
    const root = readerRef.current;
    if (!root || !scrollTarget || scrollTarget.docId !== doc?.id || isSearching) return;
    if (!scrollTarget.heading) {
      root.scrollTop = 0;
      return;
    }
    const node = document.getElementById(`docs-heading-${doc.id}-${scrollTarget.heading}`);
    if (!node) {
      root.scrollTop = 0;
      return;
    }
    const top = node.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
    root.scrollTop = Math.max(0, top - 8);
  }, [scrollTarget, doc?.id, isSearching]);

  useEffect(() => {
    const root = readerRef.current;
    if (!root || !doc || isSearching) return;
    const nodes = [...root.querySelectorAll<HTMLElement>("[data-docs-heading]")];
    if (nodes.length === 0) return;
    const visible = new Map<Element, IntersectionObserverEntry>();
    const observer = new IntersectionObserver(
      (entries) => {
        if (performance.now() < spyLock.current) return;
        for (const entry of entries) {
          if (entry.isIntersecting) visible.set(entry.target, entry);
          else visible.delete(entry.target);
        }
        const top = [...visible.values()].sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top)[0];
        const element = top?.target instanceof HTMLElement ? top.target : null;
        const level = Number(element?.dataset.docsLevel ?? 0);
        const slug = element?.dataset.docsHeading ?? null;
        const next = level > 1 ? slug : null;
        setActiveHeading((current) => (current === next ? current : next));
      },
      { root, rootMargin: "0px 0px -68% 0px", threshold: [0, 1] },
    );
    for (const node of nodes) observer.observe(node);
    return () => observer.disconnect();
  }, [doc?.id, isSearching]);

  useEffect(() => {
    const outline = document.getElementById("docs-outline-scroll");
    const currentId = activeHeading && doc ? `docs-outline-${doc.id}-${activeHeading}` : doc ? `docs-outline-${doc.id}-title` : null;
    const current = currentId ? document.getElementById(currentId) : null;
    if (!outline || !current || !outline.contains(current)) return;
    const outlineTop = outline.getBoundingClientRect().top;
    const itemTop = current.getBoundingClientRect().top;
    const itemBottom = current.getBoundingClientRect().bottom;
    const outlineBottom = outline.getBoundingClientRect().bottom;
    if (itemTop < outlineTop) outline.scrollTop -= outlineTop - itemTop;
    else if (itemBottom > outlineBottom) outline.scrollTop += itemBottom - outlineBottom;
  }, [doc?.id, activeHeading]);

  if (!doc) {
    return (
      <div id="docs-editor" data-text-find="" className="flex min-h-0 min-w-0 flex-1 bg-zinc-900">
        <p id="docs-empty" className="px-6 py-4 text-sm text-zinc-500">
          No documentation pages are available.
        </p>
      </div>
    );
  }

  return (
    <div
      id="docs-editor"
      data-text-find=""
      data-find-owner=""
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-zinc-900"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
          event.preventDefault();
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }
      }}
    >
      <div id="docs-editor-toolbar" className="shrink-0 border-b border-zinc-800 bg-zinc-950/40 px-3 py-2">
        <div id="docs-editor-toolbar-inner" className="flex flex-wrap items-center gap-2">
          <div id="docs-search-field" className="relative min-w-44 flex-1">
            <Search id="docs-search-icon" size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-zinc-500" />
            <input
              id="docs-search"
              ref={searchInputRef}
              data-find-input=""
              type="text"
              value={query}
              spellCheck={false}
              placeholder="Search docs…"
              aria-label="Search docs"
              onChange={(event) => {
                setQuery(event.target.value);
                setSearchReturn(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  setQuery("");
                  return;
                }
                if (event.key === "Enter" && searchMatches[0]) {
                  event.preventDefault();
                  openFromSearch(searchMatches[0].docId, searchMatches[0].headingId);
                }
              }}
              className="h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 pr-20 pl-8 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500"
            />
            <div id="docs-search-actions" className="absolute top-0 right-1.5 flex h-full items-center gap-1">
              {query ? (
                <button
                  id="docs-search-clear"
                  type="button"
                  aria-label="Clear search"
                  title="Clear search"
                  onClick={() => setQuery("")}
                  className="flex size-6 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <X id="docs-search-clear-icon" size={13} />
                </button>
              ) : (
                <kbd id="docs-search-shortcut" className="pointer-events-none hidden rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 font-mono text-[10px] text-zinc-500 sm:inline">
                  Ctrl+F
                </kbd>
              )}
            </div>
          </div>
        </div>
        <p id="docs-search-status" className="sr-only" aria-live="polite">
          {isSearching ? `${searchMatches.length} docs match` : ""}
        </p>
      </div>

      <div id={`docs-panel-${initialTab}`} className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <nav id="docs-outline" aria-label="Documentation outline" className="flex w-80 max-w-[48%] shrink-0 flex-col border-r border-zinc-800 bg-zinc-950/60">
          <div id="docs-outline-header" className="flex h-8 shrink-0 items-center border-b border-zinc-800 px-3">
            <span id="docs-outline-title" className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
              Outline
            </span>
          </div>
          <div id="docs-outline-scroll" className="min-h-0 flex-1 overflow-y-auto px-2 py-1.5">
            {pages.map((page) => (
              <OutlinePage
                key={page.id}
                page={page}
                selected={page.id === doc.id}
                activeHeading={page.id === doc.id ? activeHeading : null}
                onOpen={(id, heading) => {
                  setSearchReturn(null);
                  if (isSearching) setQuery("");
                  open(id, heading);
                }}
              />
            ))}
          </div>
        </nav>
        <div id="docs-reader" ref={readerRef} role="region" aria-label={isSearching ? "Documentation search" : doc.title} className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <article id={isSearching ? "docs-article-search" : `docs-article-${doc.id}`} className="mx-auto w-full max-w-3xl px-8 pt-6 pb-[40vh]">
            {isSearching ? (
              <DocsSearchResults
                query={deferredQuery}
                matches={searchMatches}
                onSelect={openFromSearch}
                onClearSearch={() => setQuery("")}
              />
            ) : (
              <>
                {searchReturn ? (
                  <button
                    id="docs-search-return"
                    type="button"
                    onClick={() => {
                      setQuery(searchReturn);
                      setSearchReturn(null);
                    }}
                    className="mb-4 inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950/70 px-2.5 py-1 text-xs text-sky-300 hover:bg-zinc-800"
                  >
                    <ArrowLeft id="docs-search-return-icon" size={12} />
                    Back to search "{searchReturn.trim()}"
                  </button>
                ) : null}
                <DocsMarkdown
                  doc={doc}
                  onOpen={open}
                  onOpenUrl={(url) => {
                    void openAppLink(url).catch(() => undefined);
                  }}
                />
              </>
            )}
          </article>
        </div>
      </div>
    </div>
  );
}

function OutlinePage({
  page,
  selected,
  activeHeading,
  onOpen,
}: {
  page: DocPage;
  selected: boolean;
  activeHeading: string | null;
  onOpen: (id: string, heading: string | null) => void;
}) {
  const groups = outlineGroups(page.headings);
  const childActive = groups.some((group) => group.heading.id === activeHeading || group.children.some((child) => child.id === activeHeading));
  return (
    <div id={`docs-outline-group-${page.id}`} className="mt-1.5 first:mt-0">
      <button
        id={`docs-outline-${page.id}-title`}
        type="button"
        aria-current={selected && !childActive ? "location" : undefined}
        onClick={() => onOpen(page.id, null)}
        className={cn(
          "flex h-7 w-full min-w-0 items-center rounded px-2 text-left text-[13px] font-medium",
          selected && !childActive ? "bg-zinc-800 text-zinc-100" : "text-zinc-200 hover:bg-zinc-800/70",
        )}
      >
        <span id={`docs-outline-${page.id}-title-label`} className="min-w-0 truncate">
          {page.title}
        </span>
      </button>
      {groups.length > 0 ? (
        <ul id={`docs-outline-${page.id}-sections`} className="mt-0.5 flex flex-col">
          {groups.map((group) => (
            <li id={`docs-outline-${page.id}-item-${group.heading.id}`} key={group.heading.id}>
              <OutlineButton pageId={page.id} heading={group.heading} active={activeHeading === group.heading.id} depth={2} onOpen={onOpen} />
              {group.children.length > 0 ? (
                <ul id={`docs-outline-${page.id}-${group.heading.id}-children`} className="flex flex-col">
                  {group.children.map((child) => (
                    <li id={`docs-outline-${page.id}-item-${child.id}`} key={child.id}>
                      <OutlineButton pageId={page.id} heading={child} active={activeHeading === child.id} depth={3} onOpen={onOpen} />
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function OutlineButton({
  pageId,
  heading,
  active,
  depth,
  onOpen,
}: {
  pageId: string;
  heading: DocHeading;
  active: boolean;
  depth: 2 | 3;
  onOpen: (id: string, heading: string | null) => void;
}) {
  return (
    <button
      id={`docs-outline-${pageId}-${heading.id}`}
      type="button"
      title={heading.text}
      aria-current={active ? "location" : undefined}
      onClick={() => onOpen(pageId, heading.id)}
      className={cn(
        "flex h-6 w-full min-w-0 items-center rounded pr-2 text-left text-xs",
        depth === 3 ? "pl-7" : "pl-4",
        active ? "bg-zinc-800 text-sky-300" : "text-zinc-500 hover:bg-zinc-800/70 hover:text-zinc-200",
      )}
    >
      <span id={`docs-outline-${pageId}-${heading.id}-label`} className="min-w-0 truncate">
        {heading.text}
      </span>
    </button>
  );
}

function outlineGroups(headings: DocHeading[]): OutlineGroup[] {
  const groups: OutlineGroup[] = [];
  for (const heading of headings) {
    if (heading.level < 2) continue;
    if (heading.level === 2 || groups.length === 0) groups.push({ heading, children: [] });
    else groups[groups.length - 1].children.push(heading);
  }
  return groups;
}
