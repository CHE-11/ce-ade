import { Check, ExternalLink, Search, Store, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SkillInstallReport, SkillMarketGroup, SkillMarketHit, SkillMarketPreview, SkillMarketSkill, SkillScope } from "../../../../../types/workbench";
import { messageOf } from "../../../lib/tree";
import { cn } from "../../../lib/cn";
import { openAppLink } from "../../../lib/open-link";
import { useSkills } from "../../../lib/stores/skills";
import { useOnline } from "../../../lib/use-online";
import { installLocalSkills, installMarketSkills, listLocalSkills, previewMarketSkill, searchMarketSkills } from "../../../lib/workbench-client";
import { Button } from "../../Button";
import { Dialog } from "../../Dialogs/Dialog";

const fieldClass = "min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-sky-500 disabled:opacity-50";

const SCOPE_LABEL: Record<SkillScope, string> = { library: "Library", project: "This project", always: "Every project" };

const ANTHROPIC_SKILLS_URL = "https://github.com/anthropics/skills";
const VERCEL_SKILLS_URL = "https://github.com/vercel-labs/agent-skills";
const EXAMPLES = [
  { id: "anthropic", label: "Anthropic", source: ANTHROPIC_SKILLS_URL },
  { id: "vercel", label: "Vercel", source: VERCEL_SKILLS_URL },
];

const BROWSE_SOURCES = [
  {
    id: "marketplaces",
    label: "Public marketplaces",
    links: [
      { id: "skills-sh", label: "Skills.sh", url: "https://skills.sh/", description: "Install rankings, official publishers, and shareable packs" },
      { id: "skillsmp", label: "SkillsMP", url: "https://skillsmp.com/", description: "Search a broad index of public skills" },
      { id: "voltagent", label: "VoltAgent", url: "https://github.com/VoltAgent/claude-code-skills", description: "Curated skills from developers and the community" },
      { id: "agskills", label: "AGSkills.dev", url: "https://www.agskills.dev/", description: "Inspect skill packages and install commands" },
      { id: "github", label: "GitHub", url: "https://github.com/search?q=path%3ASKILL.md&type=code", description: "Find SKILL.md files using GitHub code search" },
    ],
  },
  {
    id: "official",
    label: "Official repositories and examples",
    links: [
      { id: "anthropic", label: "Anthropic Skills", url: ANTHROPIC_SKILLS_URL, description: "Document processing, frontend design, and skill creation" },
      { id: "openai", label: "OpenAI Plugins", url: "https://github.com/openai/plugins", description: "Codex workflows and integrations" },
      { id: "vercel", label: "Vercel Agent Skills", url: VERCEL_SKILLS_URL, description: "React, frontend performance, and web development" },
      { id: "supabase", label: "Supabase Agent Skills", url: "https://github.com/supabase/agent-skills", description: "PostgreSQL design and query performance" },
      { id: "azure", label: "Microsoft Azure Skills", url: "https://github.com/microsoft/azure-skills", description: "Azure infrastructure and deployment" },
      { id: "cloudflare", label: "Cloudflare Skills", url: "https://github.com/cloudflare/skills", description: "Workers and edge development" },
      { id: "examples", label: "Agent Skills Examples", url: "https://github.com/agentskills/agentskills/blob/main/docs/skill-creation/quickstart.mdx", description: "A worked example from the Agent Skills standard" },
    ],
  },
];

type RowState = { state: "adding" | "added" | "replace" | "error"; message?: string };
type LocatorKind = "url" | "path" | "repo";

function locatorKind(value: string): LocatorKind | null {
  const text = value.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text) || /^(www\.)?(github\.com|skills\.sh)\//i.test(text)) return "url";
  if (/^[A-Za-z]:[\\/]/.test(text) || text.startsWith("\\\\") || text.startsWith("./") || text.startsWith(".\\") || text.startsWith("/") || text.includes("\\")) return "path";
  if (/^[\w.-]+\/[\w.-]+\/[\w.-]+$/.test(text) || /^[\w.-]+\/[\w.-]+@[\w./+-]+(\/[\w.-]+)?$/.test(text)) return "url";
  if (/^[\w.-]+\/[\w.-]+$/.test(text)) return "repo";
  return null;
}

function domKey(value: string) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = (hash * 33 + value.charCodeAt(index)) >>> 0;
  const slug = value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return `${(slug || "skill").slice(0, 48)}-${hash.toString(36)}`;
}

function installCount(value: number) {
  if (value >= 1_000_000) {
    const scaled = value / 1_000_000;
    const digits = scaled >= 10 ? scaled.toFixed(0) : scaled.toFixed(1).replace(/\.0$/, "");
    return `${digits}m`;
  }
  if (value >= 1_000) return `${Math.round(value / 1000)}k`;
  return String(value);
}

function addedCopy(report: SkillInstallReport) {
  if (report.installed.length === 1) {
    const item = report.installed[0];
    return item.replaced ? `Replaced ${item.name}.` : `Added ${item.name}.`;
  }
  return `Added ${report.installed.length} skills.`;
}

export function SkillMarketDialog({
  project,
  skills,
  sid,
  onClose,
  libraryOnly = false,
}: {
  libraryOnly?: boolean;
  project: string | null;
  skills: { scope: SkillScope; folder: string }[];
  sid: (id: string) => string;
  onClose: () => void;
}) {
  const online = useOnline();
  const [scope, setScope] = useState<SkillScope>("library");
  const [tab, setTab] = useState<"market" | "computer">(() => (online ? "market" : "computer"));
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SkillMarketHit[]>([]);
  const [preview, setPreview] = useState<SkillMarketPreview | null>(null);
  const [previewFor, setPreviewFor] = useState("");
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [searching, setSearching] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [groups, setGroups] = useState<SkillMarketGroup[]>([]);
  const [localLoading, setLocalLoading] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);
  const requestRef = useRef(0);
  const timerRef = useRef(0);

  const taken = new Set(skills.filter((skill) => skill.scope === scope || skill.scope === "library").map((skill) => skill.folder.toLowerCase()));

  useEffect(() => {
    setRows({});
  }, [scope]);

  useEffect(() => {
    let alive = true;
    listLocalSkills(project).then(
      (next) => {
        if (!alive) return;
        setGroups(next);
        setLocalLoading(false);
      },
      (caught) => {
        if (!alive) return;
        setLocalError(messageOf(caught));
        setLocalLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [project]);

  const runQuery = useCallback((text: string, mode: "auto" | "now") => {
    const trimmed = text.trim();
    const kind = locatorKind(trimmed);
    if (!trimmed) {
      requestRef.current += 1;
      setHits([]);
      setPreview(null);
      setPreviewFor("");
      setLookupError(null);
      setSearching(false);
      return;
    }
    if (mode === "auto" && kind === "repo") {
      requestRef.current += 1;
      setHits([]);
      setPreview(null);
      setPreviewFor("");
      setLookupError(null);
      setSearching(false);
      return;
    }
    if (mode === "auto" && !kind && trimmed.length < 2) {
      requestRef.current += 1;
      setHits([]);
      setPreview(null);
      setPreviewFor("");
      setSearching(false);
      return;
    }
    if (!online && kind !== "path") {
      requestRef.current += 1;
      setHits([]);
      setPreview(null);
      setPreviewFor("");
      setLookupError("Searching the skill marketplace requires an internet connection. You can still install skills from your computer.");
      setSearching(false);
      return;
    }
    const request = ++requestRef.current;
    setSearching(true);
    setLookupError(null);
    const task = kind ? previewMarketSkill(trimmed) : searchMarketSkills(trimmed);
    task.then(
      (result) => {
        if (requestRef.current !== request) return;
        if (kind) {
          const next = result as SkillMarketPreview;
          setPreview(next);
          setPreviewFor(trimmed);
          setHits([]);
          setPicked(new Set(next.skills.length === 1 && !next.skills[0]?.blocked ? [next.skills[0].id] : []));
        } else {
          setHits(result as SkillMarketHit[]);
          setPreview(null);
          setPreviewFor("");
        }
        setSearching(false);
      },
      (caught) => {
        if (requestRef.current !== request) return;
        setHits([]);
        setPreview(null);
        setPreviewFor("");
        setLookupError(messageOf(caught));
        setSearching(false);
      },
    );
  }, [online]);

  useEffect(() => {
    const timer = window.setTimeout(() => runQuery(query, "auto"), 300);
    timerRef.current = timer;
    return () => window.clearTimeout(timer);
  }, [query, runQuery]);

  const lookupNow = () => {
    window.clearTimeout(timerRef.current);
    runQuery(query, "now");
  };

  const finish = (key: string, report: SkillInstallReport) => {
    const installed = report.installed.length > 0;
    setRows((current) => {
      const next = { ...current };
      if (installed) {
        next[key] = { state: "added" };
        for (const item of report.installed) next[`folder:${item.folder.toLowerCase()}`] = { state: "added" };
      } else if (report.conflicts.length > 0 && report.errors.length === 0) {
        next[key] = { state: "replace", message: `A skill named "${report.conflicts[0]}" is already in Library${scope === "library" ? "" : ` or ${SCOPE_LABEL[scope]}`}.` };
      } else {
        next[key] = { state: "error", message: report.errors[0] ?? report.conflicts[0] ?? "That skill was not added." };
      }
      return next;
    });
    const parts = [];
    if (installed) parts.push(addedCopy(report));
    if (report.conflicts.length > 0) {
      parts.push(report.conflicts.map((folder) => `"${folder}" is already in Library${scope === "library" ? "" : ` or ${SCOPE_LABEL[scope]}`}.`).join(" "));
    }
    if (report.errors.length > 0) parts.push(report.errors.join(" "));
    setBanner(parts.length ? { tone: installed && report.errors.length === 0 && report.conflicts.length === 0 ? "ok" : "warn", text: parts.join(" ") } : null);
    if (installed || scope !== "library") {
      void useSkills.getState().refresh();
    }
  };

  const add = (key: string, work: () => Promise<SkillInstallReport>) => {
    setRows((current) => ({ ...current, [key]: { state: "adding" } }));
    setBanner(null);
    work().then(
      (report) => finish(key, report),
      (caught) => {
        const message = messageOf(caught);
        setRows((current) => ({ ...current, [key]: { state: "error", message } }));
        setBanner({ tone: "warn", text: message });
      },
    );
  };

  const exists = (folder: string) => taken.has(folder.toLowerCase()) && rows[`folder:${folder.toLowerCase()}`]?.state !== "added";
  const rowOf = (key: string, folder: string) => rows[key] ?? rows[`folder:${folder.toLowerCase()}`];

  const addRemote = (key: string, source: string, folders: string[], folder: string) => {
    const replace = exists(folder) || rows[key]?.state === "replace";
    add(key, () => installMarketSkills(project, scope, source, folders, replace));
  };

  const addLocal = (key: string, paths: string[], folder: string) => {
    const replace = exists(folder) || rows[key]?.state === "replace";
    add(key, () => installLocalSkills(project, scope, paths, replace));
  };

  const kind = locatorKind(query);
  const activePreview = preview && previewFor === query.trim() ? preview : null;
  const selectable = (activePreview?.skills ?? []).filter((skill) => !skill.blocked);
  const selected = selectable.filter((skill) => picked.has(skill.id));

  const addSelected = () => {
    if (!activePreview || selected.length === 0) return;
    const source = query.trim();
    if (activePreview.kind === "local") {
      add("preview-selected", () => installLocalSkills(project, scope, selected.map((skill) => skill.id), false));
      return;
    }
    add("preview-selected", () => installMarketSkills(project, scope, source, selected.map((skill) => skill.id), false));
  };

  return (
    <Dialog id={sid("skills-market-dialog")} title="Add skills" open onClose={onClose} panelClassName="max-w-3xl"
      headerActions={libraryOnly && <button id={sid("skills-market-close")} type="button" aria-label="Close marketplace" onClick={onClose} className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white">
        <X id={sid("skills-market-x")} size={16} />
      </button>}>
      <div id={sid("skills-market-layout")} className="flex flex-col gap-3">
        <div id={sid("skills-market-toolbar")} className="flex flex-wrap items-center gap-2">
          <div id={sid("skills-market-tabs")} className="flex rounded-md border border-zinc-700 p-0.5">
            <button
              id={sid("skills-market-tab-market")}
              type="button"
              aria-pressed={tab === "market"}
              onClick={() => setTab("market")}
              className={cn("h-7 rounded px-2.5 text-xs", tab === "market" ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:text-zinc-200")}
            >
              Marketplace
            </button>
            <button
              id={sid("skills-market-tab-computer")}
              type="button"
              aria-pressed={tab === "computer"}
              onClick={() => setTab("computer")}
              className={cn("h-7 rounded px-2.5 text-xs", tab === "computer" ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:text-zinc-200")}
            >
              On this computer
            </button>
          </div>
          {!libraryOnly && <div id={sid("skills-market-scope")} className="flex min-w-48 flex-1 rounded-md border border-zinc-700 p-0.5">
            {(["library", "project", "always"] as const).map((item) => (
              <button
                id={sid(`skills-market-scope-${item}`)}
                key={item}
                type="button"
                aria-pressed={scope === item}
                disabled={item === "project" && !project}
                title={item === "project" && !project ? "Open a project to add a skill to it." : `Copy skills into ${SCOPE_LABEL[item].toLowerCase()}`}
                onClick={() => setScope(item)}
                className={cn(
                  "h-7 flex-1 rounded px-2 text-xs",
                  scope === item ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
                  item === "project" && !project && "cursor-not-allowed opacity-40",
                )}
              >
                {SCOPE_LABEL[item]}
              </button>
            ))}
          </div>}
        </div>
        <p id={sid("skills-market-note")} className="text-xs leading-5 text-zinc-500">
          {libraryOnly ? "Install skills into the shared Skill Library for use with / or @skill:." : scope === "library" ? "Save to Library only. Drag a skill into a project section later to use it." : `Save to Library and ${SCOPE_LABEL[scope]}. Replace updates both copies.`}
        </p>
        {banner ? (
          <p id={sid("skills-market-banner")} className={cn("text-xs leading-5", banner.tone === "ok" ? "text-emerald-300" : "text-amber-300")}>
            {banner.text}
          </p>
        ) : null}
        {tab === "market" ? (
          <div id={sid("skills-market-search-pane")} className="flex flex-col gap-3">
            {!online ? (
              <p id={sid("skill-market-offline")} role="status" className="rounded border border-amber-900/80 bg-amber-950/50 px-2.5 py-1.5 text-xs text-amber-200">
                Offline mode — searching skills.sh and GitHub links requires an internet connection. Switch to "On this computer" or paste a local folder path.
              </p>
            ) : null}
            <div id={sid("skills-market-search-row")} className="flex items-center gap-2">
              <Search id={sid("skills-market-search-icon")} size={14} className="shrink-0 text-zinc-500" />
              <input
                id={sid("skills-market-query")}
                autoFocus
                value={query}
                placeholder="Search skills.sh, or paste a GitHub or skills.sh link"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    lookupNow();
                  }
                }}
                className={fieldClass}
              />
              <Button id={sid("skills-market-lookup")} variant="secondary" disabled={!query.trim() || searching} onClick={lookupNow}>
                {kind ? "Look up" : "Search"}
              </Button>
            </div>
            {searching ? (
              <p id={sid("skills-market-searching")} className="text-xs text-zinc-500">
                {kind ? "Looking up that link…" : "Searching skills.sh…"}
              </p>
            ) : null}
            {lookupError ? (
              <p id={sid("skills-market-lookup-error")} className="text-xs leading-5 text-amber-300">
                {lookupError}
              </p>
            ) : null}
            {kind === "repo" && !searching && !activePreview ? (
              <p id={sid("skills-market-repo-hint")} className="text-xs text-zinc-500">
                Press Enter to look up {query.trim()} on GitHub.
              </p>
            ) : null}
            {!query.trim() && !searching ? (
              <div id={sid("skills-market-examples")} className="flex flex-col gap-2">
                <p id={sid("skills-market-examples-copy")} className="text-xs leading-5 text-zinc-500">
                  Search by name, or start from a collection.
                </p>
                <div id={sid("skills-market-example-row")} className="flex flex-wrap gap-2">
                  {EXAMPLES.map((example) => (
                    <button
                      id={sid(`skills-market-example-${example.id}`)}
                      key={example.id}
                      type="button"
                      onClick={() => setQuery(example.source)}
                      className="rounded-md border border-zinc-700 px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
                    >
                      {example.label}
                    </button>
                  ))}
                </div>
                {BROWSE_SOURCES.map((group) => (
                  <section id={sid(`skills-market-browse-${group.id}`)} key={group.id} aria-labelledby={sid(`skills-market-browse-title-${group.id}`)} className="flex flex-col gap-1.5 pt-1">
                    <h3 id={sid(`skills-market-browse-title-${group.id}`)} className="text-xs font-medium text-zinc-400">
                      {group.label}
                    </h3>
                    <div id={sid(`skills-market-browse-links-${group.id}`)} className="flex flex-wrap gap-2">
                      {group.links.map((link) => (
                        <a
                          id={sid(`skills-market-link-${group.id}-${link.id}`)}
                          key={link.id}
                          href={link.url}
                          title={link.description}
                          onClick={(event) => {
                            event.preventDefault();
                            void openAppLink(link.url, "default").catch((caught: unknown) => setBanner({ tone: "warn", text: messageOf(caught) }));
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-700 px-2 py-1 text-xs text-sky-300 hover:bg-zinc-800"
                        >
                          {link.label}
                          <ExternalLink id={sid(`skills-market-link-icon-${group.id}-${link.id}`)} size={11} aria-hidden="true" />
                        </a>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            ) : null}
            {activePreview ? (
              <div id={sid("skills-market-preview")} className="flex flex-col gap-2">
                <div id={sid("skills-market-preview-head")} className="flex items-center gap-2">
                  <p id={sid("skills-market-preview-label")} className="min-w-0 flex-1 truncate text-xs text-zinc-400" title={activePreview.label}>
                    {activePreview.label}
                  </p>
                  {activePreview.skills.length > 1 ? (
                    <button
                      id={sid("skills-market-select-all")}
                      type="button"
                      onClick={() => setPicked(allSelected(selectable, picked) ? new Set() : new Set(selectable.map((skill) => skill.id)))}
                      className="shrink-0 text-xs text-sky-400 hover:text-sky-300"
                    >
                      {allSelected(selectable, picked) ? "Clear" : "Select all"}
                    </button>
                  ) : null}
                </div>
                {activePreview.notice ? (
                  <p id={sid("skills-market-preview-notice")} className="text-xs leading-5 text-zinc-500">
                    {activePreview.notice}
                  </p>
                ) : null}
                {activePreview.skills.length === 0 ? null : (
                  <div id={sid("skills-market-preview-list")} className="flex flex-col divide-y divide-zinc-800 rounded-md border border-zinc-800">
                    {activePreview.skills.map((skill) => (
                      <PreviewRow
                        key={skill.id || skill.folder}
                        sid={sid}
                        skill={skill}
                        many={activePreview.skills.length > 1}
                        picked={picked.has(skill.id)}
                        onPick={(on) =>
                          setPicked((current) => {
                            const next = new Set(current);
                            if (on) next.add(skill.id);
                            else next.delete(skill.id);
                            return next;
                          })
                        }
                        status={rowOf(previewKey(skill), skill.folder)}
                        exists={exists(skill.folder)}
                        onAdd={() => (activePreview.kind === "local" ? addLocal(previewKey(skill), [skill.id], skill.folder) : addRemote(previewKey(skill), query.trim(), [skill.id], skill.folder))}
                      />
                    ))}
                  </div>
                )}
                {activePreview.skills.length > 1 ? (
                  <div id={sid("skills-market-preview-actions")} className="flex justify-end">
                    <Button id={sid("skills-market-add-selected")} variant="primary" disabled={selected.length === 0 || rows["preview-selected"]?.state === "adding"} onClick={addSelected}>
                      {rows["preview-selected"]?.state === "adding" ? "Adding…" : selected.length > 0 ? `Add ${selected.length}` : "Add selected"}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {hits.length > 0 ? (
              <div id={sid("skills-market-hits")} className="flex flex-col divide-y divide-zinc-800 rounded-md border border-zinc-800">
                {hits.map((hit) => {
                  const key = `hit:${hit.id}`;
                  const url = `https://skills.sh/${hit.id.split("/").map(encodeURIComponent).join("/")}`;
                  const linkLabel = `Open ${hit.name} on skills.sh in the default browser`;
                  return (
                    <div id={sid(`skills-market-hit-${domKey(hit.id)}`)} key={hit.id} className="flex items-center gap-3 px-3 py-2">
                      <span id={sid(`skills-market-hit-copy-${domKey(hit.id)}`)} className="min-w-0 flex-1">
                        <span id={sid(`skills-market-hit-name-${domKey(hit.id)}`)} className="block truncate text-sm text-zinc-100">
                          {hit.name}
                        </span>
                        <span id={sid(`skills-market-hit-source-${domKey(hit.id)}`)} className="block truncate text-[11px] text-zinc-500" title={hit.source}>
                          {hit.source}
                          {hit.installs > 0 ? ` · ${installCount(hit.installs)} installs` : ""}
                        </span>
                        {rowOf(key, hit.skillId)?.message ? (
                          <span id={sid(`skills-market-hit-message-${domKey(hit.id)}`)} className="block truncate text-[11px] text-amber-300">
                            {rowOf(key, hit.skillId)?.message}
                          </span>
                        ) : null}
                      </span>
                      <a
                        id={sid(`skills-market-hit-link-${domKey(hit.id)}`)}
                        href={url}
                        title={linkLabel}
                        aria-label={linkLabel}
                        onClick={(event) => {
                          event.preventDefault();
                          void openAppLink(url, "default").catch((caught: unknown) => setBanner({ tone: "warn", text: messageOf(caught) }));
                        }}
                        className="flex size-7 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        <ExternalLink id={sid(`skills-market-hit-link-icon-${domKey(hit.id)}`)} size={14} aria-hidden="true" />
                      </a>
                      <AddButton
                        id={sid(`skills-market-hit-add-${domKey(hit.id)}`)}
                        status={rowOf(key, hit.skillId)}
                        exists={exists(hit.skillId)}
                        onAdd={() => addRemote(key, hit.source, [hit.skillId], hit.skillId)}
                      />
                    </div>
                  );
                })}
              </div>
            ) : null}
            {query.trim().length >= 2 && !kind && !searching && !lookupError && hits.length === 0 && !activePreview ? (
              <p id={sid("skills-market-no-hits")} className="text-xs text-zinc-500">
                No GitHub skills matched. Paste a link to the skill, or try another name.
              </p>
            ) : null}
          </div>
        ) : (
          <div id={sid("skills-market-computer")} className="flex flex-col gap-3">
            {localLoading ? (
              <p id={sid("skills-market-computer-loading")} className="text-xs text-zinc-500">
                Looking for skills from Claude, Codex, and Cursor…
              </p>
            ) : null}
            {localError ? (
              <p id={sid("skills-market-computer-error")} className="text-xs leading-5 text-amber-300">
                {localError}
              </p>
            ) : null}
            {!localLoading && !localError && groups.length === 0 ? (
              <p id={sid("skills-market-computer-empty")} className="text-xs leading-5 text-zinc-500">
                No skills from Claude, Codex, Cursor, or other agents were found on this computer.
              </p>
            ) : null}
            {groups.map((group) => (
              <section id={sid(`skills-market-group-${domKey(`${group.platform}-${group.place}`)}`)} key={`${group.platform}:${group.root}`} className="flex flex-col gap-1">
                <h3 id={sid(`skills-market-group-title-${domKey(`${group.platform}-${group.place}`)}`)} className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
                  {group.platform} · {group.place}
                </h3>
                <p id={sid(`skills-market-group-path-${domKey(`${group.platform}-${group.place}`)}`)} className="truncate text-[10px] text-zinc-600" title={group.root}>
                  {group.root}
                </p>
                {group.notice ? (
                  <p id={sid(`skills-market-group-notice-${domKey(`${group.platform}-${group.place}`)}`)} className="text-[11px] text-zinc-500">
                    {group.notice}
                  </p>
                ) : null}
                <div id={sid(`skills-market-group-list-${domKey(`${group.platform}-${group.place}`)}`)} className="flex flex-col divide-y divide-zinc-800 rounded-md border border-zinc-800">
                  {group.skills.map((skill) => {
                    const key = `local:${skill.id}`;
                    return (
                      <div id={sid(`skills-market-local-${domKey(skill.id)}`)} key={skill.id} className="flex items-center gap-3 px-3 py-2">
                        <span id={sid(`skills-market-local-copy-${domKey(skill.id)}`)} className="min-w-0 flex-1">
                          <span id={sid(`skills-market-local-name-${domKey(skill.id)}`)} className="block truncate text-sm text-zinc-100">
                            {skill.name}
                          </span>
                          {skill.description ? (
                            <span id={sid(`skills-market-local-description-${domKey(skill.id)}`)} className="block truncate text-[11px] text-zinc-500" title={skill.description}>
                              {skill.description}
                            </span>
                          ) : null}
                          {skill.notice || rowOf(key, skill.folder)?.message ? (
                            <span id={sid(`skills-market-local-message-${domKey(skill.id)}`)} className="block truncate text-[11px] text-amber-300">
                              {rowOf(key, skill.folder)?.message ?? skill.notice}
                            </span>
                          ) : null}
                        </span>
                        <AddButton
                          id={sid(`skills-market-local-add-${domKey(skill.id)}`)}
                          status={rowOf(key, skill.folder)}
                          exists={exists(skill.folder)}
                          disabled={skill.blocked}
                          onAdd={() => addLocal(key, [skill.id], skill.folder)}
                        />
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}

function previewKey(skill: SkillMarketSkill) {
  return `preview:${skill.id || skill.folder}`;
}

function allSelected(skills: SkillMarketSkill[], picked: Set<string>) {
  return skills.length > 0 && skills.every((skill) => picked.has(skill.id));
}

function PreviewRow({
  sid,
  skill,
  many,
  picked,
  onPick,
  status,
  exists,
  onAdd,
}: {
  // The standalone editor may check this row without React's JSX attribute types.
  key?: string;
  sid: (id: string) => string;
  skill: SkillMarketSkill;
  many: boolean;
  picked: boolean;
  onPick: (on: boolean) => void;
  status: RowState | undefined;
  exists: boolean;
  onAdd: () => void;
}) {
  const key = domKey(skill.id || skill.folder);
  return (
    <div id={sid(`skills-market-preview-row-${key}`)} className="flex items-center gap-3 px-3 py-2">
      {many ? (
        <input
          id={sid(`skills-market-preview-check-${key}`)}
          type="checkbox"
          checked={picked}
          disabled={skill.blocked}
          aria-label={`Select ${skill.name}`}
          onChange={(event) => onPick(event.target.checked)}
          className="shrink-0 accent-sky-500"
        />
      ) : (
        <Store id={sid(`skills-market-preview-icon-${key}`)} size={14} className="shrink-0 text-zinc-500" />
      )}
      <span id={sid(`skills-market-preview-copy-${key}`)} className="min-w-0 flex-1">
        <span id={sid(`skills-market-preview-name-${key}`)} className="block truncate text-sm text-zinc-100">
          {skill.name}
          {skill.files > 0 ? <span id={sid(`skills-market-preview-files-${key}`)} className="ml-2 text-[11px] font-normal text-zinc-500">{skill.files} files</span> : null}
        </span>
        {skill.description ? (
          <span id={sid(`skills-market-preview-description-${key}`)} className="block truncate text-[11px] text-zinc-500" title={skill.description}>
            {skill.description}
          </span>
        ) : null}
        <span id={sid(`skills-market-preview-origin-${key}`)} className="block truncate text-[11px] text-zinc-600" title={skill.origin}>
          {skill.origin}
        </span>
        {skill.notice || status?.message ? (
          <span id={sid(`skills-market-preview-message-${key}`)} className="block truncate text-[11px] text-amber-300">
            {status?.message ?? skill.notice}
          </span>
        ) : null}
      </span>
      <AddButton id={sid(`skills-market-preview-add-${key}`)} status={status} exists={exists} disabled={skill.blocked} onAdd={onAdd} />
    </div>
  );
}

function AddButton({ id, status, exists, disabled, onAdd }: { id: string; status: RowState | undefined; exists: boolean; disabled?: boolean; onAdd: () => void }) {
  if (status?.state === "added") {
    return (
      <span id={`${id}-added`} className="inline-flex h-6 shrink-0 items-center gap-1 px-1.5 text-xs text-emerald-300">
        <Check id={`${id}-added-icon`} size={12} />
        Added
      </span>
    );
  }
  const replace = exists || status?.state === "replace";
  return (
    <Button
      id={id}
      size="xs"
      variant={replace ? "outline" : "primary"}
      disabled={disabled || status?.state === "adding"}
      title={replace ? "Move the current skill to the Recycle Bin and copy this one in its place." : "Copy this skill into the selected list"}
      onClick={onAdd}
    >
      {status?.state === "adding" ? "Adding…" : replace ? "Replace" : "Add"}
    </Button>
  );
}
