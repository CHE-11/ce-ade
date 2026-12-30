import { reconcile } from "./runtime/background-jobs";
import { listen } from "@tauri-apps/api/event";
import { pointerDown, runWhenIdle } from "./input-gate";
import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AiCommitDraft, AiPrompts, AiSettings, AppSettings, BatchProgress, BatchStatus, BranchDeletion, BulkStashResult, CreatedPullRequest, CreatePullRequestRequest, DirtyChoice, FileChange, GistPublishOptions, LastCommit, PublishRequest, PullRequestCounts, RepoDiff, RepoStatus, StashEntry, StashKeepSource, TreeNode, UndoSummary } from "../../../types/git";
import type { PullRequestActionResult } from "./pull-requests";
import {
  aiSettings,
  amendCommit,
  applyStash,
  dropAllStashes as dropAllStashesRequest,
  lastCommit,
  lastUndo,
  matchRemote as matchRemoteRequest,
  restoreAllStashes as restoreAllStashesRequest,
  uncommitLast,
  undoLastAction,
  discardChanges as discardFilesRequest,
  appSettings,
  batchCommit,
  batchPull,
  batchPush,
  checkoutBranch as checkoutBranchRequest,
  createBranch as createBranchRequest,
  deleteBranch as deleteBranchRequest,
  createPullRequest as createPullRequestRequest,
  pullRequestCounts,
  dropStash,
  keepStashFile as keepStashFileRequest,
  publishGist,
  publishRepo,
  deleteFolder as deleteFolderOnDisk,
  discoverRepos,
  generateCommitMessage,
  gitAvailable,
  ignoreChange as ignoreFile,
  listStashes,
  stashPaths,
  cloneRepo as cloneRepository,
  initRepo,
  openChange as openFile,
  abortMerge as abortMergeRequest,
  finishMerge as finishMergeRequest,
  openInEditor as openFolderInEditor,
  openMergeInEditor as openMergeRequest,
  openInTerminal as openFolderInTerminal,
  revealInExplorer as revealFolderInExplorer,
  patchAppSettings,
  revealChange as revealFile,
  themeCss,
  type ChangeOpenMode,
  type IgnoreKind,
  repoDiff,
  repoStatuses,
} from "./git-client";
import { withDefaultPrompts } from "./commit-prompts";
import { baseName, collectRepos, containingRoot, findTreeNode, hiddenTreeItems, hideRemovedRepos, messageOf, missingFolderError, normalizePath, pathEquals, pathIsInside, pickedFolderPath } from "./tree";
import { applyUserThemeCss, publishAppearance } from "./appearance";
import {
  DEFAULT_EDITOR_ID,
  DEFAULT_MENU_EDITORS,
  type EditorId,
} from "./editors";
import { publishToolbarLabels, readToolbarLabels } from "./toolbar-labels";
import { publishTreeStyle, readTreeStyle, type TreeStyle } from "./tree-style";
import { publishExplorerMetrics, explorerMetricsFromSettings } from "./explorer-metrics";
import { publishProjectsMetrics, projectsMetricsFromSettings } from "./projects-metrics";
import { publishSearchMetrics, searchMetricsFromSettings } from "./search-metrics";
import { applySkillsMetrics, skillsMetricsFromSettings } from "./skills-metrics";
import { publishChatMetrics, chatMetricsFromSettings } from "./chat-metrics";
import { publishStatusBarMetrics, statusBarMetricsFromSettings } from "./status-bar-metrics";
import { publishTerminalMetrics, terminalMetricsFromSettings } from "./terminal-metrics";
import { clampZoom, publishBaseFont, publishZoom, readZoom, ZOOM_EVENT } from "./zoom";
import { checkOnline, isOnline, subscribeOnline } from "./use-online";

type SelectMode = "replace" | "toggle" | "range";

const VERBOSITY_KEY = "ce-ade.commit-verbosity";
const PROMPT_KEY = "ce-ade.commit-prompt";
// Workbench schedules active-project checks from fs-changed. Reconcile
// external Git changes and repositories outside that watch less frequently.
const CHECK_INTERVAL_MS = 30_000;

function readPromptSlot(): number {
  try {
    const raw = localStorage.getItem(PROMPT_KEY);
    if (raw === "1" || raw === "2" || raw === "3") {
      return Number(raw);
    }
    if (localStorage.getItem(VERBOSITY_KEY) === "descriptive") {
      return 1;
    }
  } catch {
    return 2;
  }
  return 2;
}

function joinCommit(subject: string, description: string) {
  const summary = subject.trim();
  const detail = description.trim();
  if (!detail) {
    return summary;
  }
  return `${summary}\n\n${detail}`;
}

type SavedCommit = { message: string; description: string };

function commitKey(path: string) {
  return normalizePath(path);
}

function isNetworkFetchError(message: string) {
  const lower = message.toLowerCase();
  return (
    lower.includes("could not resolve host") ||
    lower.includes("failed to connect") ||
    lower.includes("unable to access") ||
    lower.includes("could not read from remote") ||
    lower.includes("connection timed out") ||
    lower.includes("timed out") ||
    lower.includes("network is unreachable") ||
    lower.includes("temporary failure in name resolution") ||
    lower.includes("no route to host")
  );
}

function batchFailure(results: BatchProgress[]) {
  const failed = results.filter((row) => row.status === "failed");
  if (failed.length === 0) {
    return null;
  }
  if (failed.length === 1) {
    return `${failed[0].repo}: ${failed[0].message}`;
  }
  return failed.map((row) => `${row.repo}: ${row.message}`).join(" ");
}

function samePaths(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((path, index) => pathEquals(path, right[index] ?? ""));
}

function treeKey(node: TreeNode): string {
  return `${node.kind}\u0000${node.path}\u0000${node.children.map(treeKey).join("\u0001")}`;
}

function sameTrees(left: readonly TreeNode[], right: readonly TreeNode[]) {
  return left.length === right.length && left.every((node, index) => treeKey(node) === treeKey(right[index]));
}

function statusKey(status: RepoStatus) {
  return [
    status.path,
    status.name,
    status.branch,
    status.branchCount,
    status.detached,
    status.upstream ?? "",
    status.github,
    status.gist,
    status.ahead,
    status.behind,
    status.dirty,
    status.staged,
    status.unstaged,
    status.untracked,
    status.defaultBranch ?? "",
    status.hasCommits,
    status.error ?? "",
  ].join("\u0000");
}

function sameStatuses(current: Record<string, RepoStatus>, rows: readonly RepoStatus[]) {
  const keys = Object.keys(current);
  return keys.length === rows.length && rows.every((row) => current[row.path] && statusKey(current[row.path]) === statusKey(row));
}

function diffKey(diff: RepoDiff | null) {
  if (!diff) {
    return "";
  }
  const files = diff.files
    .map((file) => `${file.path}\u0000${file.previousPath ?? ""}\u0000${file.status}\u0000${file.staged}`)
    .join("\u0001");
  return `${diff.truncated}\u0000${diff.patch}\u0000${files}`;
}

function stashKey(stashes: readonly StashEntry[]) {
  return stashes
    .map((stash) => `${stash.id}\u0000${stash.message}\u0000${stash.committedAt}\u0000${stash.pull}`)
    .join("\u0001");
}

function rememberPrompt(value: number) {
  localStorage.setItem(PROMPT_KEY, String(value));
}

function promptSlot(value: number | null) {
  return value === 1 || value === 2 || value === 3 ? value : 2;
}

function reduceLog(current: BatchProgress[], next: BatchProgress) {
  const reversedIndex = [...current]
    .reverse()
    .findIndex((entry) => entry.repo === next.repo && entry.action === next.action && entry.status === "running");
  if (reversedIndex >= 0 && next.status !== "running") {
    const index = current.length - 1 - reversedIndex;
    const copy = [...current];
    copy[index] = next;
    return copy;
  }
  return [...current, next].slice(-500);
}

export interface WorkspaceOptions {
  /** Folders scanned for repositories. The workbench passes the active project folder. */
  roots: readonly string[];
  /** Called with a folder the user picked, created, or cloned outside `roots`. */
  onAddProject?: (path: string, source?: "picker") => void | Promise<void>;
}

const MAX_WORKSPACE_CACHE = 4;
type WorkspaceSnapshot = {
  trees: TreeNode[];
  statuses: Record<string, RepoStatus>;
  activePath: string | null;
  selectedPaths: string[];
  diff: RepoDiff | null;
  stashes: StashEntry[];
  discoveredTrees: TreeNode[];
  discoveredKey: string;
};
const workspaceCache = new Map<string, WorkspaceSnapshot>();

function writeWorkspaceCache(key: string, snapshot: WorkspaceSnapshot) {
  if (!key) return;
  if (workspaceCache.has(key)) workspaceCache.delete(key);
  workspaceCache.set(key, snapshot);
  while (workspaceCache.size > MAX_WORKSPACE_CACHE) {
    const oldest = workspaceCache.keys().next().value;
    if (oldest === undefined) break;
    workspaceCache.delete(oldest);
  }
}

export function useWorkspace({ roots: projectRoots, onAddProject }: WorkspaceOptions) {
  const [rootPaths, setRootPaths] = useState<string[]>([]);
  const [trees, setTrees] = useState<TreeNode[]>([]);
  const [statuses, setStatuses] = useState<Record<string, RepoStatus>>({});
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [diff, setDiff] = useState<RepoDiff | null>(null);
  const [stashes, setStashes] = useState<StashEntry[]>([]);
  const [undo, setUndo] = useState<UndoSummary | null>(null);
  const [headCommit, setHeadCommit] = useState<LastCommit | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [commitDescription, setCommitDescription] = useState("");
  const [commitPrompts, setCommitPrompts] = useState<AiPrompts>(withDefaultPrompts(undefined));
  const [selectedPrompt, setSelectedPrompt] = useState(readPromptSlot);
  const [logs, setLogs] = useState<BatchProgress[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [statusLoading, setStatusLoading] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [refreshingPath, setRefreshingPath] = useState<string | null>(null);
  const [detailToken, setDetailToken] = useState(0);
  const [gitReady, setGitReady] = useState(true);
  const [openaiReady, setOpenaiReady] = useState<boolean | null>(null);
  const [generating, setGenerating] = useState(false);
  const [generatingPaths, setGeneratingPaths] = useState<string[]>([]);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiAction, setAiAction] = useState<"commit" | "push" | "refresh" | null>(null);
  const [aiPushPhase, setAiPushPhase] = useState<"idle" | "running" | "done">("idle");
  const [aiPushTotal, setAiPushTotal] = useState(0);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<AiCommitDraft[]>([]);
  const [pullPaths, setPullPaths] = useState<string[] | null>(null);
  const [pushPaths, setPushPaths] = useState<string[] | null>(null);
  const [pullDialogOpen, setPullDialogOpen] = useState(false);
  const [pushDialogOpen, setPushDialogOpen] = useState(false);
  const [removedRepos, setRemovedRepos] = useState<string[]>([]);
  const [toolbarLabels, setToolbarLabels] = useState(readToolbarLabels);
  const [treeStyle, setTreeStyle] = useState<TreeStyle>(readTreeStyle);
  const [prCounts, setPrCounts] = useState<Record<string, PullRequestCounts>>({});

  const sharedRef = useRef(false);
  const zoomRef = useRef(readZoom());
  const rootPathsRef = useRef<string[]>([]);
  const removedRef = useRef<string[]>([]);
  const sourceTreesRef = useRef<TreeNode[]>([]);
  const discoveredTreesRef = useRef<TreeNode[]>([]);
  const discoveredKeyRef = useRef("");
  const [discoveredToken, setDiscoveredToken] = useState(0);
  const anchorRef = useRef<string | null>(null);
  const repoPathsRef = useRef<string[]>([]);
  const logGeneration = useRef(0);
  const seenGeneration = useRef(0);
  const busyRef = useRef(false);
  const discoveringRef = useRef(false);
  const gitReadyRef = useRef(true);
  const scanRef = useRef<Promise<string[]> | null>(null);
  const scanRootsRef = useRef("");
  const scanGeneration = useRef(0);
  const statusGeneration = useRef(0);
  const statusPollRef = useRef<Promise<void> | null>(null);
  const statusesRef = useRef<Record<string, RepoStatus>>({});
  const activePathRef = useRef<string | null>(null);
  const selectedPathsRef = useRef<string[]>([]);
  const lastOpenedRef = useRef<string | null>(null);
  const restoreLastOpenedRef = useRef(false);
  const scanErrorRef = useRef<string | null>(null);
  const interactionEpoch = useRef(0);
  const diffRef = useRef(diff);
  diffRef.current = diff;
  const stashesRef = useRef(stashes);
  stashesRef.current = stashes;
  const diffRepoRef = useRef<string | null>(null);
  const diffRequestRef = useRef(0);
  const stashRepoRef = useRef<string | null>(null);
  const historyRequestRef = useRef(0);
  const savedCommitsRef = useRef<Record<string, SavedCommit>>({});
  const commitDraftRef = useRef<{ path: string | null; message: string; description: string }>({
    path: null,
    message: "",
    description: "",
  });
  const draftRevRef = useRef<Record<string, number>>({});
  const generateTokenRef = useRef<Record<string, number>>({});
  const generateEpochRef = useRef(0);
  const aiRunRef = useRef(0);

  const repos = useMemo(() => trees.flatMap((node) => collectRepos(node)), [trees]);
  const hiddenItems = useMemo(
    () => hiddenTreeItems(discoveredTreesRef.current, removedRepos, rootPaths),
    [removedRepos, rootPaths, trees, discoveredToken],
  );
  const repoPaths = useMemo(() => repos.map((repo) => repo.path), [repos]);

  useEffect(() => {
    repoPathsRef.current = repoPaths;
  }, [repoPaths]);

  const beginWork = (action: string) => {
    interactionEpoch.current += 1;
    busyRef.current = true;
    setBusyAction(action);
  };

  const endWork = () => {
    busyRef.current = false;
    setBusyAction(null);
  };

  useEffect(() => {
    gitReadyRef.current = gitReady;
  }, [gitReady]);

  useEffect(() => {
    activePathRef.current = activePath;
    selectedPathsRef.current = selectedPaths;
  }, [activePath, selectedPaths]);

  useEffect(() => {
    if (!activePath) {
      return;
    }
    if (lastOpenedRef.current && pathEquals(lastOpenedRef.current, activePath)) {
      return;
    }
    lastOpenedRef.current = activePath;
    if (!sharedRef.current) {
      return;
    }
    void patchAppSettings({ lastOpenedRepo: activePath }).catch((caught) => setError(messageOf(caught)));
  }, [activePath]);

  useEffect(() => {
    statusesRef.current = statuses;
  }, [statuses]);

  const loadStatuses = useCallback(async (paths: string[], quiet = false, fetchRemote = false) => {
    const generation = ++statusGeneration.current;
    const shouldFetch = fetchRemote && isOnline();
    if (paths.length === 0) {
      setStatuses((current) => (Object.keys(current).length === 0 ? current : {}));
      setStatusLoading(false);
      return;
    }
    if (!quiet) {
      setStatusLoading(true);
    }
    try {
      const rawRows = await repoStatuses(paths, shouldFetch);
      let hitNetworkFetchError = false;
      const nonNetworkFailed: RepoStatus[] = [];
      const rows = rawRows.map((row) => {
        if (shouldFetch && row.error?.startsWith("git fetch failed")) {
          if (!isOnline() || isNetworkFetchError(row.error)) {
            hitNetworkFetchError = true;
            return { ...row, error: null };
          }
          nonNetworkFailed.push(row);
        }
        return row;
      });
      if (hitNetworkFetchError) {
        void checkOnline();
      }
      if (generation !== statusGeneration.current) return;
      setStatuses((current) => (sameStatuses(current, rows) ? current : Object.fromEntries(rows.map((row) => [row.path, row]))));
      if (shouldFetch) {
        const failed = nonNetworkFailed;
        if (failed.length === 1) {
          setError(`${failed[0].name}: ${failed[0].error}`);
        } else if (failed.length > 1) {
          setError(
            `Could not check ${failed.length} repositories for remote commits. ${failed[0].name}: ${failed[0].error}`,
          );
        } else {
          setError((current) =>
            current?.includes("git fetch failed") || current?.startsWith("Could not check ") ? null : current,
          );
        }
      }
    } catch (caught) {
      if (generation !== statusGeneration.current) return;
      setError(messageOf(caught));
    } finally {
      if (generation === statusGeneration.current) {
        setStatusLoading(false);
      }
    }
  }, []);

  const applyVisibleTrees = useCallback((source: TreeNode[]) => {
    sourceTreesRef.current = source;
    const found = source.flatMap((node) => collectRepos(node));
    const present = (path: string | null) => (path ? (found.find((repo) => pathEquals(repo.path, path))?.path ?? null) : null);
    const currentActive = activePathRef.current;
    let nextActive = present(currentActive);
    const restoring = restoreLastOpenedRef.current;
    if (!nextActive && restoring) {
      nextActive = present(lastOpenedRef.current);
    }
    restoreLastOpenedRef.current = false;
    setTrees((current) => (sameTrees(current, source) ? current : source));
    setSelectedPaths((current) => {
      const kept = current.filter((path) => found.some((repo) => pathEquals(repo.path, path)));
      if (kept.length > 0) {
        return kept.length === current.length ? current : kept;
      }
      if (restoring && nextActive) {
        return [nextActive];
      }
      return kept.length === current.length ? current : kept;
    });
    if (restoring && nextActive && !present(currentActive)) {
      anchorRef.current = nextActive;
    }
    if (currentActive === null ? nextActive !== null : nextActive === null || !pathEquals(currentActive, nextActive)) {
      diffRequestRef.current += 1;
      setDiff(null);
      setDiffLoading(nextActive !== null);
    }
    activePathRef.current = nextActive;
    setActivePath(nextActive);
    return found.map((repo) => repo.path);
  }, []);

  const reloadTrees = useCallback(
    async (roots: string[], quiet = false, fetchRemote = false) => {
      const rootsKey = JSON.stringify(roots);
      if (scanRef.current && scanRootsRef.current === rootsKey) {
        if (quiet) {
          return repoPathsRef.current;
        }
        return scanRef.current;
      }
      scanRootsRef.current = rootsKey;
      const generation = ++scanGeneration.current;

      const run = (async () => {
        interactionEpoch.current += 1;
        if (roots.length === 0) {
          discoveredTreesRef.current = [];
          discoveredKeyRef.current = "";
          sourceTreesRef.current = [];
          setTrees([]);
          setStatuses({});
          setSelectedPaths([]);
          selectedPathsRef.current = [];
          activePathRef.current = null;
          setActivePath(null);
          return [];
        }
        if (!quiet) {
          discoveringRef.current = true;
          setDiscovering(true);
          scanErrorRef.current = null;
          setError(null);
        }
        try {
          const results = await Promise.all(
            roots.map(async (root) => {
              try {
                const discovered = await discoverRepos(root);
                return { tree: discovered, error: null as string | null };
              } catch (caught) {
                return { tree: null, error: messageOf(caught) };
              }
            }),
          );
          const failures = results.flatMap((result) => (result.error && !missingFolderError(result.error) ? [result.error] : []));
          if (generation !== scanGeneration.current) return [];
          if (failures.length > 0) {
            const message = failures.join(" ");
            scanErrorRef.current = message;
            setError(message);
          } else if (scanErrorRef.current) {
            const previous = scanErrorRef.current;
            scanErrorRef.current = null;
            setError((current) => (current === previous ? null : current));
          }
          const discovered = results.flatMap((result) => (result.tree ? [result.tree] : []));
          discoveredTreesRef.current = discovered;
          const discoveredKey = discovered.map(treeKey).join("\u0002");
          if (discoveredKey !== discoveredKeyRef.current) {
            discoveredKeyRef.current = discoveredKey;
            setDiscoveredToken((token) => token + 1);
          }
          const nextTrees = discovered.map((node) => hideRemovedRepos(node, removedRef.current));
          const foundPaths = quiet && sameTrees(sourceTreesRef.current, nextTrees) ? repoPathsRef.current : applyVisibleTrees(nextTrees);
          await loadStatuses(foundPaths, quiet, fetchRemote);
          return foundPaths;
        } catch (caught) {
          if (generation !== scanGeneration.current) return [];
          const message = messageOf(caught);
          if (missingFolderError(message)) return [];
          scanErrorRef.current = message;
          setError(message);
          return [];
        } finally {
          if (!quiet && generation === scanGeneration.current) {
            discoveringRef.current = false;
            setDiscovering(false);
          }
        }
      })();

      scanRef.current = run;
      try {
        return await run;
      } finally {
        if (scanRef.current === run) {
          scanRef.current = null;
        }
      }
    },
    [applyVisibleTrees, loadStatuses],
  );

  const applyAiSettings = (settings: AiSettings) => {
    const next = withDefaultPrompts(settings.prompts);
    setOpenaiReady(settings.configured);
    setCommitPrompts(next);
    setSelectedPrompt((current) => {
      const slot = promptSlot(current);
      rememberPrompt(slot);
      return slot;
    });
  };

  const themeCssError = useRef<string | null>(null);
  const themeCssText = useRef<string | null>(null);

  const refreshThemeCss = useCallback(async () => {
    try {
      const css = await themeCss();
      if (css !== themeCssText.current) {
        themeCssText.current = css;
        applyUserThemeCss(css);
      }
      if (themeCssError.current) {
        const previous = themeCssError.current;
        themeCssError.current = null;
        setError((current) => (current === previous ? null : current));
      }
    } catch (caught) {
      const message = messageOf(caught);
      themeCssError.current = message;
      themeCssText.current = null;
      applyUserThemeCss("");
      setError(message);
    }
  }, []);

  const applyAppSettings = useCallback(
    async (settings: AppSettings, source: "startup" | "save" = "save") => {
      void refreshThemeCss();
      sharedRef.current = settings.shared;
      const useFilePreferences = settings.shared || source === "save";
      if (useFilePreferences) {
        const prompts = withDefaultPrompts(settings.prompts);
        const prompt = promptSlot(settings.selectedPrompt);
        zoomRef.current = clampZoom(settings.fontZoom);
        publishBaseFont(settings.baseFontSize);
        publishZoom(settings.fontZoom);
        publishAppearance(settings.theme, settings.colorMode);
        setToolbarLabels(publishToolbarLabels(settings.toolbarLabels));
        setTreeStyle(publishTreeStyle(settings));
        publishProjectsMetrics(projectsMetricsFromSettings(settings));
        publishExplorerMetrics(explorerMetricsFromSettings(settings));
        publishSearchMetrics(searchMetricsFromSettings(settings));
        applySkillsMetrics(skillsMetricsFromSettings(settings));
        publishTerminalMetrics(terminalMetricsFromSettings(settings));
        publishStatusBarMetrics(statusBarMetricsFromSettings(settings));
        publishChatMetrics(chatMetricsFromSettings(settings));
        setSelectedPrompt(prompt);
        rememberPrompt(prompt);
        setCommitPrompts(prompts);
      }

      const removed = settings.removedRepos.filter((path) => path.trim().length > 0);
      if (source === "startup") {
        const opened = settings.lastOpenedRepo.trim();
        lastOpenedRef.current = opened || null;
        restoreLastOpenedRef.current = true;
      }
      const changed = !samePaths(removedRef.current, removed);
      removedRef.current = removed;
      setRemovedRepos(removed);
      const roots = rootPathsRef.current;
      if (roots.length === 0) {
        return;
      }
      if (!changed) {
        return;
      }
      await reloadTrees(roots);
    },
    [applyVisibleTrees, loadStatuses, refreshThemeCss, reloadTrees],
  );

  const projectRootsKey = projectRoots.join("\n");
  useEffect(() => {
    const roots = projectRoots.filter((path) => path.trim().length > 0);
    if (samePaths(rootPathsRef.current, roots)) {
      return;
    }
    const prevKey = rootPathsRef.current.join("\n");
    if (rootPathsRef.current.length > 0 && prevKey) {
      writeWorkspaceCache(prevKey, {
        trees: sourceTreesRef.current,
        statuses: statusesRef.current,
        activePath: activePathRef.current,
        selectedPaths: selectedPathsRef.current,
        diff: diffRef.current,
        stashes: stashesRef.current,
        discoveredTrees: discoveredTreesRef.current,
        discoveredKey: discoveredKeyRef.current,
      });
    }
    const first = rootPathsRef.current.length === 0;
    rootPathsRef.current = roots;
    scanGeneration.current += 1;
    statusGeneration.current += 1;
    const gen = scanGeneration.current;
    scanRef.current = null;
    discoveringRef.current = false;
    setDiscovering(false);
    setStatusLoading(false);
    setRootPaths(roots);
    if (roots.length === 0) {
      activePathRef.current = null;
      selectedPathsRef.current = [];
      statusesRef.current = {};
      sourceTreesRef.current = [];
      diffRepoRef.current = null;
      setActivePath(null);
      setSelectedPaths([]);
      setTrees([]);
      setStatuses({});
      return;
    }
    const nextKey = roots.join("\n");
    const cached = workspaceCache.get(nextKey);
    if (cached) {
      workspaceCache.delete(nextKey);
      workspaceCache.set(nextKey, cached);
      sourceTreesRef.current = cached.trees;
      discoveredTreesRef.current = cached.discoveredTrees;
      discoveredKeyRef.current = cached.discoveredKey;
      statusesRef.current = cached.statuses;
      activePathRef.current = cached.activePath;
      selectedPathsRef.current = cached.selectedPaths;
      stashRepoRef.current = cached.activePath;
      diffRepoRef.current = cached.diff ? cached.activePath : null;
      restoreLastOpenedRef.current = false;
      setTrees(cached.trees);
      setStatuses(cached.statuses);
      setActivePath(cached.activePath);
      setSelectedPaths(cached.selectedPaths);
      setDiff(cached.diff);
      setStashes(cached.stashes);
      const cancelIdle = runWhenIdle(() => {
        if (scanGeneration.current !== gen || !samePaths(rootPathsRef.current, roots)) return;
        void reloadTrees(roots, true, false).catch((caught) => setError(messageOf(caught)));
      });
      return () => cancelIdle();
    }
    statusesRef.current = {};
    diffRepoRef.current = null;
    setStatuses({});
    activePathRef.current = null;
    selectedPathsRef.current = [];
    setActivePath(null);
    setSelectedPaths([]);
    restoreLastOpenedRef.current = true;
    void reloadTrees(roots, false, first && isOnline()).catch((caught) => setError(messageOf(caught)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectRootsKey, reloadTrees]);

  useEffect(() => {
    const onFocus = () => {
      void refreshThemeCss();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("config-applied", onFocus);
    return () => { window.removeEventListener("focus", onFocus); window.removeEventListener("config-applied", onFocus); };
  }, [refreshThemeCss]);

  useEffect(() => {
    function onZoom(event: Event) {
      const detail = (event as CustomEvent<number>).detail;
      if (typeof detail !== "number" || !sharedRef.current) {
        return;
      }
      const next = clampZoom(detail);
      if (next === zoomRef.current) {
        return;
      }
      zoomRef.current = next;
      void patchAppSettings({ fontZoom: next }).catch((caught) => setError(messageOf(caught)));
    }

    window.addEventListener(ZOOM_EVENT, onZoom);
    return () => window.removeEventListener(ZOOM_EVENT, onZoom);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [available, settings] = await Promise.all([gitAvailable(), appSettings()]);
        if (cancelled) {
          return;
        }
        setGitReady(available);
        if (!available) {
          setError("git was not found on PATH.");
        }
        await applyAppSettings(settings, "startup");
        if (cancelled) {
          return;
        }
        applyAiSettings(await aiSettings());
        if (!cancelled && settings.warning) {
          setError((current) => current ?? settings.warning);
        }
      } catch (caught) {
        if (!cancelled) {
          setError(messageOf(caught));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyAppSettings]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let active = true;
    void listen<BatchProgress>("batch-progress", (event) => {
      setLogs((current) => {
        const base = seenGeneration.current === logGeneration.current ? current : [];
        seenGeneration.current = logGeneration.current;
        return reduceLog(base, event.payload);
      });
    }).then((stop) => {
      if (active) {
        unlisten = stop;
      } else {
        stop();
      }
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const readSaved = (path: string) => savedCommitsRef.current[commitKey(path)] ?? null;

  const writeSaved = (path: string, message: string, description: string) => {
    const key = commitKey(path);
    if (!message.trim() && !description.trim()) {
      if (!(key in savedCommitsRef.current)) {
        return;
      }
      const next = { ...savedCommitsRef.current };
      delete next[key];
      savedCommitsRef.current = next;
      return;
    }
    savedCommitsRef.current = {
      ...savedCommitsRef.current,
      [key]: { message, description },
    };
  };

  const forgetSaved = (path: string) => {
    writeSaved(path, "", "");
  };

  const showSaved = (path: string | null) => {
    const saved = path ? readSaved(path) : null;
    const message = saved?.message ?? "";
    const description = saved?.description ?? "";
    commitDraftRef.current = { path, message, description };
    setCommitMessage(message);
    setCommitDescription(description);
  };

  useEffect(() => {
    showSaved(activePath);
  }, [activePath]);

  useEffect(() => {
    if (!activePath) {
      diffRequestRef.current += 1;
      diffRepoRef.current = null;
      setDiff(null);
      setDiffLoading(false);
      stashRepoRef.current = null;
      setStashes([]);
      return;
    }
    const request = diffRequestRef.current + 1;
    diffRequestRef.current = request;
    const requested = activePath;
    let cancelled = false;
    if (!stashRepoRef.current || !pathEquals(stashRepoRef.current, requested)) {
      stashRepoRef.current = requested;
      setStashes([]);
    }
    if (!diffRepoRef.current || !pathEquals(diffRepoRef.current, requested)) {
      diffRepoRef.current = null;
      setDiff(null);
    }
    setDiffLoading(true);
    void listStashes(requested)
      .then((next) => {
        if (cancelled || diffRequestRef.current !== request || !pathEquals(activePathRef.current ?? "", requested)) {
          return;
        }
        setStashes((current) => (stashKey(current) === stashKey(next) ? current : next));
      })
      .catch((caught) => {
        if (cancelled || diffRequestRef.current !== request) {
          return;
        }
        setStashes([]);
        const message = messageOf(caught);
        if (!missingFolderError(message)) setError(message);
      });
    void repoDiff(requested)
      .then((next) => {
        if (cancelled || diffRequestRef.current !== request || !pathEquals(activePathRef.current ?? "", requested)) {
          return;
        }
        diffRepoRef.current = requested;
        setDiff(next);
      })
      .catch((caught) => {
        if (cancelled || diffRequestRef.current !== request) {
          return;
        }
        diffRepoRef.current = null;
        setDiff(null);
        const message = messageOf(caught);
        if (!missingFolderError(message)) setError(message);
      })
      .finally(() => {
        if (!cancelled && diffRequestRef.current === request) {
          setDiffLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activePath, detailToken]);

  const loadHistory = async (repo: string | null) => {
    historyRequestRef.current += 1;
    const request = historyRequestRef.current;
    if (!repo) {
      setUndo(null);
      setHeadCommit(null);
      return;
    }
    const [undoResult, commitResult] = await Promise.allSettled([lastUndo(repo), lastCommit(repo)]);
    if (historyRequestRef.current !== request) {
      return;
    }
    setUndo(undoResult.status === "fulfilled" ? undoResult.value : null);
    setHeadCommit(commitResult.status === "fulfilled" ? commitResult.value : null);
  };

  useEffect(() => {
    void loadHistory(activePath);
  }, [activePath, detailToken]);

  const pickFolder = async (title: string) => {
    const picked = await open({
      directory: true,
      multiple: false,
      title,
    });
    return pickedFolderPath(picked);
  };

  const persistRoots = async (paths: string[]) => {
    const added = paths.filter((path) => !rootPathsRef.current.some((root) => pathEquals(root, path)));
    rootPathsRef.current = paths;
    setRootPaths(paths);
    for (const path of added) {
      await onAddProject?.(path);
    }
  };

  const chooseFolder = async () => {
    const picked = await pickFolder("Open a project folder");
    if (!picked) {
      return;
    }
    setError(null);
    try {
      await onAddProject?.(picked, "picker");
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const createNewRepo = async (picked: string) => {
    const path = picked.trim();
    if (!path) {
      throw new Error("Choose a folder on disk.");
    }
    await initRepo(path);
    const current = rootPathsRef.current;
    const roots = containingRoot(current, path)
      ? current
      : [...current.filter((root) => !pathIsInside(path, root)), path];
    if (roots !== current) {
      await persistRoots(roots);
    }
    const found = await reloadTrees(roots);
    const created = found.find((repo) => pathEquals(repo, path)) ?? path;
    anchorRef.current = created;
    interactionEpoch.current += 1;
    activePathRef.current = created;
    selectedPathsRef.current = [created];
    setActivePath(created);
    setSelectedPaths([created]);
  };

  const createNewGist = async (picked: string, options: GistPublishOptions) => {
    const path = picked.trim();
    if (!path) {
      throw new Error("Choose a folder on disk.");
    }
    logGeneration.current += 1;
    seenGeneration.current = logGeneration.current;
    setLogs([]);
    beginWork("publish");
    setError(null);
    try {
      try {
        await initRepo(path);
      } catch (caught) {
        if (!messageOf(caught).toLowerCase().includes("already a git repository")) {
          throw caught;
        }
      }
      const rows = await repoStatuses([path], false);
      const status = rows[0];
      if (!status || status.error) {
        throw new Error(status?.error ?? "Could not read the repository.");
      }
      if (status.github !== null) {
        throw new Error("This folder already has an origin remote.");
      }
      if (!status.hasCommits) {
        const message = options.description.trim() || "Create gist";
        const progress = await batchCommit([{ path, message }]);
        const problem = progress.find((row) => row.status === "failed" || row.status === "skipped");
        if (problem) {
          if (problem.message.includes("Nothing to commit")) {
            throw new Error("Add at least one file before creating a gist.");
          }
          throw new Error(problem.message);
        }
      }
      await publishGist(path, options);
      await finishBatch();
      const current = rootPathsRef.current;
      const roots = containingRoot(current, path)
        ? current
        : [...current.filter((root) => !pathIsInside(path, root)), path];
      if (roots !== current) {
        await persistRoots(roots);
      }
      const found = await reloadTrees(roots);
      const created = found.find((repo) => pathEquals(repo, path)) ?? path;
      anchorRef.current = created;
      interactionEpoch.current += 1;
      activePathRef.current = created;
      selectedPathsRef.current = [created];
      setActivePath(created);
      setSelectedPaths([created]);
    } catch (caught) {
      const message = messageOf(caught);
      setError(message);
      throw new Error(message);
    } finally {
      endWork();
    }
  };

  const cloneRepo = async (url: string, destination: string) => {
    const remote = url.trim();
    const path = destination.trim();
    if (!remote) {
      throw new Error("Enter a repository URL.");
    }
    if (!path) {
      throw new Error("Choose a destination folder.");
    }
    await cloneRepository(remote, path);
    const current = rootPathsRef.current;
    const roots = containingRoot(current, path)
      ? current
      : [...current.filter((root) => !pathIsInside(path, root)), path];
    if (roots !== current) {
      await persistRoots(roots);
    }
    const found = await reloadTrees(roots);
    const cloned = found.find((repo) => pathEquals(repo, path)) ?? path;
    anchorRef.current = cloned;
    interactionEpoch.current += 1;
    activePathRef.current = cloned;
    selectedPathsRef.current = [cloned];
    setActivePath(cloned);
    setSelectedPaths([cloned]);
  };

  const addRootFolder = chooseFolder;

  const refresh = async () => {
    if (rootPathsRef.current.length > 0) {
      await reloadTrees(rootPathsRef.current, false, isOnline());
      setDetailToken((token) => token + 1);
      if (isOnline()) {
        void loadPrCounts(repoPathsRef.current);
      }
    }
  };

  const checkForChanges = useCallback(async (): Promise<"retry" | undefined> => {
    // Visibility changes already trigger reconciliation.
    if (document.hidden || !gitReadyRef.current) return;
    if (
      pointerDown() ||
      busyRef.current ||
      discoveringRef.current ||
      scanRef.current ||
      statusPollRef.current
    ) {
      return "retry";
    }
    const paths = repoPathsRef.current;
    if (paths.length === 0) {
      return;
    }
    const epoch = interactionEpoch.current;
    const activeAtStart = activePathRef.current;
    const diffRequestAtStart = diffRequestRef.current;

    let interrupted = false;
    const run = (async () => {
      let rows: RepoStatus[];
      try {
        rows = await repoStatuses(paths);
      } catch {
        return;
      }
      if (!pollStillCurrent(epoch, paths)) {
        interrupted = true;
        return;
      }
      setStatuses((current) => (sameStatuses(current, rows) ? current : Object.fromEntries(rows.map((row) => [row.path, row]))));

      const active = activePathRef.current;
      if (!active || !activeAtStart || !pathEquals(active, activeAtStart) || !paths.some((path) => pathEquals(path, active))) {
        return;
      }
      try {
        const [diffResult, stashResult] = await Promise.allSettled([repoDiff(active), listStashes(active)]);
        if (
          diffRequestRef.current !== diffRequestAtStart ||
          !pollStillCurrent(epoch, paths) ||
          !activePathRef.current ||
          !pathEquals(activePathRef.current, active)
        ) {
          interrupted = true;
          return;
        }
        if (diffResult.status === "fulfilled") {
          const next = diffResult.value;
          setDiff((current) => (diffKey(current) === diffKey(next) ? current : next));
        }
        if (stashResult.status === "fulfilled") {
          const listed = stashResult.value;
          setStashes((current) => (stashKey(current) === stashKey(listed) ? current : listed));
        }
      } catch {
        // A background check leaves the open diff in place.
      }
    })();

    statusPollRef.current = run;
    try {
      await run;
      if (interrupted) return "retry";
    } finally {
      if (statusPollRef.current === run) {
        statusPollRef.current = null;
      }
    }

    function pollStillCurrent(startedAt: number, startedPaths: readonly string[]) {
      return (
        interactionEpoch.current === startedAt &&
        !pointerDown() &&
        !busyRef.current &&
        !discoveringRef.current &&
        !scanRef.current &&
        samePaths(startedPaths, repoPathsRef.current)
      );
    }
  }, []);

  const checkRef = useRef(checkForChanges);
  checkRef.current = checkForChanges;

  useEffect(() => reconcile(() => checkRef.current(), CHECK_INTERVAL_MS, "visible"), []);

  const selectRepo = (path: string, mode: SelectMode) => {
    interactionEpoch.current += 1;
    const current = selectedPathsRef.current;
    let next: string[];
    if (mode === "toggle") {
      anchorRef.current = path;
      next = current.includes(path) ? current.filter((item) => item !== path) : [...current, path];
    } else if (mode === "range" && anchorRef.current) {
      const order = repoPathsRef.current;
      const start = order.indexOf(anchorRef.current);
      const end = order.indexOf(path);
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start];
        next = order.slice(from, to + 1);
      } else {
        anchorRef.current = path;
        next = [path];
      }
    } else {
      anchorRef.current = path;
      next = [path];
    }
    const previous = activePathRef.current;
    const opened = next.length === 0 ? null : next.includes(path) ? path : previous && next.includes(previous) ? previous : next[0];
    if (previous === null ? opened !== null : opened === null || !pathEquals(previous, opened)) {
      diffRequestRef.current += 1;
      setDiff(null);
      setDiffLoading(opened !== null);
    }
    selectedPathsRef.current = next;
    activePathRef.current = opened;
    setSelectedPaths(next);
    setActivePath(opened);
  };

  const selectRepos = (paths: string[], selected: boolean) => {
    if (paths.length === 0) {
      return;
    }
    interactionEpoch.current += 1;
    const current = selectedPathsRef.current;
    let next: string[];
    if (selected) {
      const have = new Set(current);
      next = [...current];
      for (const path of paths) {
        if (!have.has(path)) {
          next.push(path);
        }
      }
    } else {
      const remove = new Set(paths);
      next = current.filter((path) => !remove.has(path));
    }
    const previous = activePathRef.current;
    const opened = next.length === 0 ? null : selected ? paths[0] : previous && next.includes(previous) ? previous : next[0];
    if (opened) {
      anchorRef.current = opened;
    }
    if (previous === null ? opened !== null : opened === null || !pathEquals(previous, opened)) {
      diffRequestRef.current += 1;
      setDiff(null);
      setDiffLoading(opened !== null);
    }
    selectedPathsRef.current = next;
    activePathRef.current = opened;
    setSelectedPaths(next);
    setActivePath(opened);
  };

  const clearSelection = () => {
    interactionEpoch.current += 1;
    diffRequestRef.current += 1;
    selectedPathsRef.current = [];
    activePathRef.current = null;
    setSelectedPaths([]);
    setActivePath(null);
    setDiff(null);
    setDiffLoading(false);
  };

  const persistRemoved = async (paths: string[]) => {
    await patchAppSettings({ removedRepos: paths });
    removedRef.current = paths;
    setRemovedRepos(paths);
  };

  const openInEditor = async (path: string, editor: EditorId = "default") => {
    setError(null);
    try {
      await openFolderInEditor(path, editor);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const revealInExplorer = async (path: string) => {
    setError(null);
    try {
      await revealFolderInExplorer(path);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const openInTerminal = async (path: string) => {
    setError(null);
    try {
      await openFolderInTerminal(path);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const removeRepo = async (path: string) => {
    if (trees.length === 0 || removedRef.current.some((item) => pathEquals(item, path))) {
      return;
    }
    const node = findTreeNode(sourceTreesRef.current, path);
    const hideContents = node?.kind === "folder";
    if (hideContents && rootPathsRef.current.some((root) => pathEquals(root, path))) {
      return;
    }
    setError(null);
    try {
      const nextRemoved = [...removedRef.current, path];
      await persistRemoved(nextRemoved);
      const nextSource = sourceTreesRef.current.map((node) => hideRemovedRepos(node, nextRemoved));
      applyVisibleTrees(nextSource);
      setStatuses((current) => {
        const next = { ...current };
        let changed = false;
        for (const key of Object.keys(next)) {
          if (pathEquals(key, path) || (hideContents && pathIsInside(path, key))) {
            delete next[key];
            changed = true;
          }
        }
        return changed ? next : current;
      });
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const restoreRemoved = async (paths: string[]) => {
    const roots = rootPathsRef.current;
    if (roots.length === 0 || paths.length === 0) {
      return false;
    }
    setError(null);
    try {
      const next = removedRef.current.filter((path) => !paths.some((item) => pathEquals(item, path)));
      await persistRemoved(next);
      await reloadTrees(roots);
      return true;
    } catch (caught) {
      setError(messageOf(caught));
      return false;
    }
  };

  const deleteFolder = async (path: string) => {
    const roots = rootPathsRef.current;
    const owner = containingRoot(roots, path);
    if (!owner) {
      setError("That folder is outside the open folders.");
      return;
    }
    if (pathEquals(path, owner)) {
      setError("An open folder cannot be deleted.");
      return;
    }
    beginWork("delete");
    setError(null);
    try {
      await deleteFolderOnDisk(owner, path);
      const next = removedRef.current.filter((item) => !pathEquals(item, path) && !pathIsInside(path, item));
      if (next.length !== removedRef.current.length) {
        await persistRemoved(next);
      }
      await reloadTrees(roots);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      endWork();
    }
  };

  const refreshRepo = async (repo: string) => {
    interactionEpoch.current += 1;
    const rows = await repoStatuses([repo]);
    setStatuses((current) => {
      const next = { ...current };
      for (const row of rows) {
        next[row.path] = row;
      }
      return next;
    });
    setDetailToken((token) => token + 1);
  };

  useEffect(() => {
    const merged = (event: Event) => {
      const path = (event as CustomEvent<string>).detail;
      if (!repos.some(repo => repo.path === path)) return;
      void loadStatuses(repos.map(repo=>repo.path), true);
      setDetailToken(token => token + 1);
    };
    window.addEventListener("ce-ade-merged-repository", merged);
    return () => window.removeEventListener("ce-ade-merged-repository", merged);
  }, [repos, loadStatuses]);

  /** Open pull request counts for `paths`. Repos without a GitHub origin or sign-in are left out. */
  const loadPrCounts = useCallback(async (paths: readonly string[]) => {
    if (!isOnline()) {
      return;
    }
    if (paths.length === 0) {
      return;
    }
    let rows: PullRequestCounts[];
    try {
      rows = await pullRequestCounts([...paths]);
    } catch {
      return;
    }
    setPrCounts((current) => {
      const next = { ...current };
      for (const path of paths) {
        delete next[path];
      }
      for (const row of rows) {
        next[row.path] = row;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    return subscribeOnline((online) => {
      if (online && repoPathsRef.current.length > 0) {
        void loadStatuses(repoPathsRef.current, true, true);
        void loadPrCounts(repoPathsRef.current);
      }
    });
  }, [loadStatuses, loadPrCounts]);

  const repoPathsKey = repoPaths.join("\u0000");
  useEffect(() => {
    if (repoPathsRef.current.length > 0) {
      if (isOnline()) {
        void loadPrCounts(repoPathsRef.current);
      }
    }
  }, [repoPathsKey, loadPrCounts]);

  const logPullRequest = (repo: string, status: BatchStatus, message: string) => {
    setLogs((current) => reduceLog(current, { repo: baseName(repo), path: repo, action: "pull-request", status, message }));
  };

  /** Run a pull request action on `repo`, log it, and refresh the repository and its PR count. */
  const runPullRequestAction = async (repo: string, work: () => Promise<string>): Promise<PullRequestActionResult> => {
    beginWork("pull-request");
    logPullRequest(repo, "running", "Working…");
    try {
      const message = await work();
      logPullRequest(repo, "ok", message);
      await refreshRepo(repo).catch(() => undefined);
      const online = isOnline();
      if (online) {
        void loadPrCounts([repo]);
      }
      return { ok: true, message };
    } catch (caught) {
      const failure = messageOf(caught);
      logPullRequest(repo, "failed", failure);
      return { ok: false, error: failure };
    } finally {
      endWork();
    }
  };

  /** Pushes the branch when needed and opens a pull request. Resolves to the new PR or an error. */
  const createPullRequest = async (repo: string, request: CreatePullRequestRequest): Promise<{ ok: true; created: CreatedPullRequest } | { ok: false; error: string }> => {
    let created: CreatedPullRequest | null = null;
    const result = await runPullRequestAction(repo, async () => {
      created = await createPullRequestRequest(repo, request);
      return created.message;
    });
    if (!result.ok) {
      return result;
    }
    return created ? { ok: true, created } : { ok: false, error: "GitHub did not return the new pull request." };
  };

  const refreshActive = async () => {
    const repo = activePathRef.current;
    if (!repo) {
      return;
    }
    const online = isOnline();
    if (online) {
      void loadPrCounts([repo]);
    }
    setRefreshingPath(repo);
    setError(null);
    interactionEpoch.current += 1;
    const epoch = interactionEpoch.current;
    try {
      const [statusResult, diffResult, stashResult] = await Promise.allSettled([
        repoStatuses([repo], online),
        repoDiff(repo),
        listStashes(repo),
      ]);
      if (interactionEpoch.current !== epoch || !activePathRef.current || !pathEquals(activePathRef.current, repo)) {
        return;
      }
      if (statusResult.status === "fulfilled") {
        let hitNetworkFetchError = false;
        const rows = statusResult.value.map((row) => {
          if (online && row.error?.startsWith("git fetch failed") && (!isOnline() || isNetworkFetchError(row.error))) {
            hitNetworkFetchError = true;
            return { ...row, error: null };
          }
          return row;
        });
        if (hitNetworkFetchError) {
          void checkOnline();
        }
        setStatuses((current) => {
          const next = { ...current };
          for (const row of rows) {
            next[row.path] = row;
          }
          return next;
        });
      }
      if (diffResult.status === "fulfilled") {
        setDiff(diffResult.value);
      }
      if (stashResult.status === "fulfilled") {
        setStashes(stashResult.value);
      }
      const failure =
        statusResult.status === "rejected"
          ? statusResult.reason
          : diffResult.status === "rejected"
            ? diffResult.reason
            : stashResult.status === "rejected"
              ? stashResult.reason
              : null;
      if (failure) {
        setError(messageOf(failure));
      }
      void loadHistory(repo);
    } finally {
      setRefreshingPath((current) => (current !== null && pathEquals(current, repo) ? null : current));
    }
  };

  const checkoutBranch = async (repo: string, name: string) => {
    const branch = name.trim();
    if (!repo || !branch) {
      return;
    }
    beginWork("branch");
    setError(null);
    try {
      await checkoutBranchRequest(repo, branch);
      await refreshRepo(repo);
    } finally {
      endWork();
    }
  };

  const createBranch = async (repo: string, name: string) => {
    const branch = name.trim();
    if (!repo || !branch) {
      return;
    }
    beginWork("branch");
    setError(null);
    try {
      await createBranchRequest(repo, branch);
      await refreshRepo(repo);
    } finally {
      endWork();
    }
  };

  const deleteBranch = async (repo: string, name: string, force: boolean, remote: boolean): Promise<BranchDeletion> => {
    beginWork("branch");
    setError(null);
    try {
      const result = await deleteBranchRequest(repo, name, force, remote);
      if (!result.unmerged) {
        await refreshRepo(repo);
      }
      return result;
    } finally {
      endWork();
    }
  };

  const discardChanges = async (repo: string, files: FileChange[]) => {
    if (!repo || files.length === 0) {
      return;
    }
    beginWork("discard");
    setError(null);
    try {
      await discardFilesRequest(
        repo,
        files.map((file) => file.path),
      );
      await refreshRepo(repo);
    } catch (caught) {
      setError(messageOf(caught));
      await refreshRepo(repo).catch(() => undefined);
    } finally {
      endWork();
    }
  };

  const ignoreChanges = async (repo: string, paths: string[]) => {
    if (!repo || paths.length === 0) {
      return;
    }
    beginWork("ignore");
    setError(null);
    try {
      for (const path of paths) {
        await ignoreFile(repo, "file", path);
      }
      await refreshRepo(repo);
    } catch (caught) {
      setError(messageOf(caught));
      await refreshRepo(repo).catch(() => undefined);
    } finally {
      endWork();
    }
  };

  const stashChanges = async (repo: string, paths: string[], message: string) => {
    if (!repo || paths.length === 0) {
      return;
    }
    beginWork("stash");
    setError(null);
    try {
      await stashPaths(repo, paths, message);
      await refreshRepo(repo);
    } catch (caught) {
      setError(messageOf(caught));
      await refreshRepo(repo).catch(() => undefined);
    } finally {
      endWork();
    }
  };

  const restoreStash = async (repo: string, id: string) => {
    await runStashAction(repo, "stash-restore", () => applyStash(repo, id, true));
  };

  const applyStashEntry = async (repo: string, id: string) => {
    await runStashAction(repo, "stash-apply", () => applyStash(repo, id, false));
  };

  const dropStashEntry = async (repo: string, id: string) => {
    await runStashAction(repo, "stash-drop", () => dropStash(repo, id));
  };

  const keepStashFile = async (repo: string, id: string, path: string, source: StashKeepSource) => {
    await runStashAction(repo, "stash-keep", () => keepStashFileRequest(repo, id, path, source));
  };

  const runStashAction = async (repo: string, action: string, work: () => Promise<void>) => {
    await runRepoAction(repo, action, work);
  };

  /** Run one git action on `repo`, then refresh it. Resolves to whether the action worked. */
  const runRepoAction = async (repo: string, action: string, work: () => Promise<unknown>) => {
    if (!repo) {
      return false;
    }
    beginWork(action);
    setError(null);
    try {
      await work();
      await refreshRepo(repo);
      return true;
    } catch (caught) {
      setError(messageOf(caught));
      await refreshRepo(repo).catch(() => undefined);
      return false;
    } finally {
      endWork();
    }
  };

  const bulkStashError = (result: BulkStashResult, verb: string) => {
    if (!result.error) {
      return null;
    }
    return result.done > 0 ? `${verb} ${result.done} ${result.done === 1 ? "stash" : "stashes"}, then stopped. ${result.error}` : result.error;
  };

  const restoreAllStashes = async (repo: string) => {
    await runRepoAction(repo, "stash-restore-all", async () => {
      const failure = bulkStashError(await restoreAllStashesRequest(repo), "Restored");
      if (failure) {
        throw new Error(failure);
      }
    });
  };

  const dropAllStashes = async (repo: string) => {
    await runRepoAction(repo, "stash-drop-all", async () => {
      const failure = bulkStashError(await dropAllStashesRequest(repo), "Discarded");
      if (failure) {
        throw new Error(failure);
      }
    });
  };

  const uncommitActive = async () => {
    const repo = activePathRef.current;
    if (repo) {
      await runRepoAction(repo, "uncommit", () => uncommitLast(repo));
    }
  };

  const matchRemote = (repo: string, dirty: DirtyChoice | null) => runRepoAction(repo, "match-remote", () => matchRemoteRequest(repo, dirty));

  const undoLast = (repo: string) => runRepoAction(repo, "undo", () => undoLastAction(repo));

  const ignoreChange = async (repo: string, kind: IgnoreKind, target: string) => {
    if (!repo) {
      return;
    }
    beginWork("ignore");
    setError(null);
    try {
      await ignoreFile(repo, kind, target);
      await refreshRepo(repo);
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      endWork();
    }
  };

  const revealChange = async (repo: string, relativePath: string) => {
    setError(null);
    try {
      await revealFile(repo, relativePath);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const openChange = async (repo: string, relativePath: string, mode: ChangeOpenMode) => {
    setError(null);
    try {
      await openFile(repo, relativePath, mode);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const reportError = (message: string) => {
    setError(message);
  };

  const finishBatch = async () => {
    interactionEpoch.current += 1;
    await loadStatuses(repoPathsRef.current);
    setDetailToken((token) => token + 1);
  };

  const runBatch = async (action: "pull" | "push", paths: string[]) => {
    if (paths.length === 0) {
      setError(action === "pull" ? "No repositories to pull." : "No repositories to push.");
      return;
    }
    logGeneration.current += 1;
    seenGeneration.current = logGeneration.current;
    setLogs([]);
    if (action === "pull") {
      setPushPaths(null);
      setPushDialogOpen(false);
    } else {
      setPullPaths(null);
      setPullDialogOpen(false);
    }
    beginWork(action);
    setError(null);
    try {
      if (action === "pull") {
        await batchPull(paths);
      } else {
        await batchPush(paths);
      }
      await finishBatch();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      endWork();
    }
  };

  const requestPull = (paths: string[]) => {
    if (paths.length === 0) {
      setError("No repositories to pull.");
      return;
    }
    setPullPaths(paths);
    setPullDialogOpen(true);
    setPushDialogOpen(false);
  };

  const cancelPull = () => {
    setPullPaths(null);
    setPullDialogOpen(false);
  };

  const hidePullDialog = () => {
    setPullDialogOpen(false);
  };

  const showPullDialog = () => {
    setPullDialogOpen(true);
    setPushDialogOpen(false);
  };

  const confirmPull = async () => {
    await runBatch("pull", pullPaths ?? []);
  };

  const replacePullLog = (path: string, status: BatchStatus, message: string) => {
    setLogs((current) =>
      current.map((entry) => (entry.action === "pull" && entry.path === path ? { ...entry, status, message } : entry)),
    );
  };

  const openMergeInEditor = async (path: string) => {
    setError(null);
    try {
      await openMergeRequest(path, DEFAULT_EDITOR_ID);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const finishMerge = async (path: string) => {
    setError(null);
    try {
      const message = await finishMergeRequest(path);
      replacePullLog(path, "ok", message);
      await refreshRepo(path);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const abortMerge = async (path: string) => {
    setError(null);
    try {
      const message = await abortMergeRequest(path);
      replacePullLog(path, "skipped", message);
      await refreshRepo(path);
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const requestPush = (paths: string[]) => {
    if (paths.length === 0) {
      setError("No repositories to push.");
      return;
    }
    setPushPaths(paths);
    setPushDialogOpen(true);
    setPullDialogOpen(false);
  };

  const cancelPush = () => {
    setPushPaths(null);
    setPushDialogOpen(false);
  };

  const hidePushDialog = () => {
    setPushDialogOpen(false);
  };

  const showPushDialog = () => {
    setPushDialogOpen(true);
    setPullDialogOpen(false);
  };

  const confirmPush = async () => {
    await runBatch("push", pushPaths ?? []);
  };

  const publishActive = async (request: PublishRequest) => {
    if (!activePath) {
      const message = "Select a repository to publish.";
      setError(message);
      throw new Error(message);
    }
    logGeneration.current += 1;
    seenGeneration.current = logGeneration.current;
    setLogs([]);
    beginWork("publish");
    setError(null);
    try {
      if (request.kind === "gist") {
        await publishGist(activePath, request.options);
      } else {
        await publishRepo(activePath, request.options);
      }
      await finishBatch();
    } catch (caught) {
      const message = messageOf(caught);
      setError(message);
      throw new Error(message);
    } finally {
      endWork();
    }
  };

  const commitActive = async () => {
    if (!activePath) {
      return;
    }
    const draft = commitDraftRef.current;
    const sameDraft = draft.path !== null && pathEquals(draft.path, activePath);
    const message = joinCommit(sameDraft ? draft.message : commitMessage, sameDraft ? draft.description : commitDescription);
    if (!message) {
      setError("Enter a commit message.");
      return;
    }
    bumpDraftRev(activePath);
    logGeneration.current += 1;
    beginWork("commit");
    setError(null);
    try {
      await batchCommit([{ path: activePath, message }]);
      forgetSaved(activePath);
      commitDraftRef.current = { path: activePath, message: "", description: "" };
      setCommitMessage("");
      setCommitDescription("");
      await finishBatch();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      endWork();
    }
  };

  const amendActive = async () => {
    const repo = activePath;
    if (!repo) {
      return;
    }
    const draft = commitDraftRef.current;
    const sameDraft = draft.path !== null && pathEquals(draft.path, repo);
    const message = joinCommit(sameDraft ? draft.message : commitMessage, sameDraft ? draft.description : commitDescription);
    if (!message) {
      setError("Enter a commit message.");
      return;
    }
    bumpDraftRev(repo);
    const amended = await runRepoAction(repo, "amend", () => amendCommit(repo, message));
    if (amended) {
      forgetSaved(repo);
      commitDraftRef.current = { path: repo, message: "", description: "" };
      setCommitMessage("");
      setCommitDescription("");
    }
  };

  const activePrompt = () => {
    const prompts = withDefaultPrompts(commitPrompts);
    return prompts[promptSlot(selectedPrompt) - 1]?.trim() ?? "";
  };

  const bumpDraftRev = (path: string) => {
    const key = commitKey(path);
    draftRevRef.current[key] = (draftRevRef.current[key] ?? 0) + 1;
  };

  const generateIntoBox = async (path: string, prompt = activePrompt()) => {
    const key = commitKey(path);
    const epoch = generateEpochRef.current;
    const token = (generateTokenRef.current[key] ?? 0) + 1;
    generateTokenRef.current[key] = token;
    const rev = draftRevRef.current[key] ?? 0;
    interactionEpoch.current += 1;
    setGeneratingPaths((current) => (current.includes(key) ? current : [...current, key]));
    setError(null);
    const stillCurrent = () => generateEpochRef.current === epoch && generateTokenRef.current[key] === token;
    try {
      const generated = await generateCommitMessage(path, prompt);
      if (!stillCurrent() || (draftRevRef.current[key] ?? 0) !== rev) {
        return;
      }
      writeSaved(path, generated.subject, generated.description);
      if (activePathRef.current && pathEquals(activePathRef.current, path)) {
        commitDraftRef.current = { path, message: generated.subject, description: generated.description };
        setCommitMessage(generated.subject);
        setCommitDescription(generated.description);
      }
    } catch (caught) {
      if (!stillCurrent()) {
        return;
      }
      setError(messageOf(caught));
    } finally {
      if (stillCurrent()) {
        setGeneratingPaths((current) => current.filter((item) => item !== key));
      }
    }
  };

  const startAiCommit = async (paths: string[], prompt = activePrompt()) => {
    if (paths.length === 0) {
      setError("No repositories with changes.");
      return;
    }

    const run = aiRunRef.current + 1;
    aiRunRef.current = run;
    setReviewError(null);
    setDrafts(
      paths.map((path) => ({
        path,
        name: baseName(path),
        message: "",
        description: "",
        error: null,
        include: true,
      })),
    );
    setAiOpen(true);
    setAiPushPhase("idle");
    setAiPushTotal(0);
    setGenerating(true);
    setError(null);
    const queue = [...paths];
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length > 0) {
        if (aiRunRef.current !== run) {
          return;
        }
        const path = queue.shift();
        if (!path) {
          return;
        }
        try {
          const generated = await generateCommitMessage(path, prompt);
          if (aiRunRef.current !== run) {
            return;
          }
          setDrafts((current) =>
            current.map((draft) =>
              draft.path === path
                ? { ...draft, message: generated.subject, description: generated.description, error: null, include: true }
                : draft,
            ),
          );
        } catch (caught) {
          if (aiRunRef.current !== run) {
            return;
          }
          setDrafts((current) =>
            current.map((draft) =>
              draft.path === path ? { ...draft, error: messageOf(caught), include: false } : draft,
            ),
          );
        }
      }
    });
    await Promise.all(workers);
    if (aiRunRef.current === run) {
      setGenerating(false);
    }
  };

  const cancelAiReview = () => {
    if (busyRef.current) {
      return;
    }
    aiRunRef.current += 1;
    setGenerating(false);
    setAiAction(null);
    setAiPushPhase("idle");
    setAiPushTotal(0);
    setReviewError(null);
    setDrafts([]);
    setAiOpen(false);
  };

  const saveDrafts = () => {
    const chosen = drafts.filter((draft) => draft.include && !draft.error && draft.message.trim().length > 0);
    if (chosen.length === 0) {
      setReviewError("No commit messages to save.");
      return;
    }
    for (const draft of chosen) {
      bumpDraftRev(draft.path);
      writeSaved(draft.path, draft.message, draft.description);
    }
    const path = activePathRef.current;
    if (path && chosen.some((draft) => pathEquals(draft.path, path))) {
      const saved = readSaved(path);
      const message = saved?.message ?? "";
      const description = saved?.description ?? "";
      commitDraftRef.current = { path, message, description };
      setCommitMessage(message);
      setCommitDescription(description);
    }
    setReviewError(null);
    setDrafts([]);
    setAiOpen(false);
  };

  const commitDrafts = async (andPush: boolean) => {
    const chosen = drafts.filter((draft) => draft.include && !draft.error && draft.message.trim().length > 0);
    const items = chosen.map((draft) => ({ path: draft.path, message: joinCommit(draft.message, draft.description) }));
    if (items.length === 0) {
      setReviewError("No commit messages to apply.");
      return;
    }
    logGeneration.current += 1;
    setAiAction(andPush ? "push" : "commit");
    beginWork(andPush ? "push" : "commit");
    setReviewError(null);
    setError(null);
    try {
      const committed = await batchCommit(items);
      const okPaths = committed.filter((row) => row.status === "ok").map((row) => row.path);
      const committedKeys = new Set(okPaths.map((path) => commitKey(path)));
      for (const draft of chosen) {
        if (committedKeys.has(commitKey(draft.path))) {
          forgetSaved(draft.path);
        } else {
          writeSaved(draft.path, draft.message, draft.description);
        }
      }
      const commitError = batchFailure(committed);
      if (okPaths.length === 0) {
        setReviewError(commitError ?? "No repositories were committed.");
        showSaved(activePathRef.current);
        return;
      }
      let pushError: string | null = null;
      if (andPush) {
        logGeneration.current += 1;
        seenGeneration.current = logGeneration.current;
        setLogs([]);
        setAiPushTotal(okPaths.length);
        setAiPushPhase("running");
        const pushed = await batchPush(okPaths);
        pushError = batchFailure(pushed);
      }
      const failure = [commitError, pushError].filter((item) => item !== null).join(" ");
      if (failure) {
        setError(failure);
      }
      showSaved(activePathRef.current);
      if (andPush) {
        setAiAction("refresh");
        await finishBatch();
        return;
      }
      setAiOpen(false);
      setDrafts([]);
      await finishBatch();
    } catch (caught) {
      setReviewError(messageOf(caught));
    } finally {
      setAiAction(null);
      endWork();
      setAiPushPhase((phase) => (phase === "running" ? "done" : phase));
    }
  };

  const clearCommitDrafts = () => {
    aiRunRef.current += 1;
    generateEpochRef.current += 1;
    setGeneratingPaths([]);
    savedCommitsRef.current = {};
    commitDraftRef.current = { path: activePathRef.current, message: "", description: "" };
    setCommitMessage("");
    setCommitDescription("");
    setGenerating(false);
    setAiAction(null);
    setAiPushPhase("idle");
    setAiPushTotal(0);
    setReviewError(null);
    setDrafts([]);
    setAiOpen(false);
  };

  const activeStatus = activePath ? (statuses[activePath] ?? null) : null;

  const next = {
    rootPaths,
    toolbarLabels,
    treeStyle,
    defaultEditor: DEFAULT_EDITOR_ID,
    menuEditors: DEFAULT_MENU_EDITORS,
    trees,
    repos,
    statuses,
    selectedPaths,
    activePath,
    activeStatus,
    diff,
    stashes,
    commitMessage,
    setCommitMessage: (message: string) => {
      const path = activePathRef.current;
      if (path) {
        bumpDraftRev(path);
      }
      const sameDraft = path !== null && commitDraftRef.current.path !== null && pathEquals(commitDraftRef.current.path, path);
      const description = sameDraft ? commitDraftRef.current.description : path ? (readSaved(path)?.description ?? "") : "";
      commitDraftRef.current = { path, message, description };
      if (path) writeSaved(path, message, description);
      setCommitMessage((current) => (current === message ? current : message));
    },
    commitDescription,
    setCommitDescription: (description: string) => {
      const path = activePathRef.current;
      if (path) {
        bumpDraftRev(path);
      }
      const sameDraft = path !== null && commitDraftRef.current.path !== null && pathEquals(commitDraftRef.current.path, path);
      const message = sameDraft ? commitDraftRef.current.message : path ? (readSaved(path)?.message ?? "") : "";
      commitDraftRef.current = { path, message, description };
      if (path) writeSaved(path, message, description);
      setCommitDescription((current) => (current === description ? current : description));
    },
    commitPrompts,
    selectedPrompt,
    setSelectedPrompt: (value: number) => {
      const slot = promptSlot(value);
      setSelectedPrompt(slot);
      rememberPrompt(slot);
      if (!sharedRef.current) {
        return;
      }
      void patchAppSettings({ selectedPrompt: slot }).catch((caught) => setError(messageOf(caught)));
    },
    applyAppSettings,
    logs,
    clearLogs: () => setLogs([]),
    busyAction,
    error,
    discovering,
    statusLoading,
    diffLoading,
    gitReady,
    openaiReady,
    refreshAi: async () => {
      applyAiSettings(await aiSettings());
    },
    generating,
    generatingBox: generatingPaths.length > 0,
    generatingActive: activePath !== null && generatingPaths.some((key) => pathEquals(key, activePath)),
    aiOpen,
    aiAction,
    aiPushPhase,
    aiPushTotal,
    reviewError,
    setAiOpen,
    drafts,
    setDrafts,
    pullPaths,
    pullDialogOpen,
    cancelPull,
    hidePullDialog,
    showPullDialog,
    pushPaths,
    pushDialogOpen,
    cancelPush,
    hidePushDialog,
    showPushDialog,
    chooseFolder,
    addRootFolder,
    createNewRepo,
    createNewGist,
    cloneRepo,
    refresh,
    refreshActive,
    /** Re-reads statuses and the active diff without fetching. Skipped while the user is busy. */
    checkForChanges,
    checkoutBranch,
    createBranch,
    deleteBranch,
    prCounts,
    activePrCounts: activePath ? (prCounts[activePath] ?? null) : null,
    refreshPrCounts: (paths: string[]) => void loadPrCounts(paths),
    runPullRequestAction,
    createPullRequest,
    refreshingActive: refreshingPath !== null && activePath !== null && pathEquals(refreshingPath, activePath),
    selectRepo,
    selectRepos,
    clearSelection,
    removedRepos,
    hiddenItems,
    openInEditor,
    openInTerminal,
    revealInExplorer,
    removeRepo,
    restoreRemoved,
    deleteFolder,
    discardChanges,
    ignoreChanges,
    stashChanges,
    restoreStash,
    applyStash: applyStashEntry,
    dropStash: dropStashEntry,
    restoreAllStashes,
    dropAllStashes,
    undo,
    headCommit,
    uncommitActive,
    amendActive,
    matchRemote,
    undoLast,
    keepStashFile,
    ignoreChange,
    revealChange,
    openChange,
    reportError,
    pullAll: () => runBatch("pull", repoPaths),
    pullSelected: () => runBatch("pull", selectedPaths),
    requestPullAll: () => requestPull(repoPaths),
    requestPullSelected: () => requestPull(selectedPaths),
    openMergeInEditor,
    finishMerge,
    abortMerge,
    requestPullActive: () => {
      if (activePath) {
        requestPull([activePath]);
      }
    },
    confirmPull,
    requestPushAll: () => requestPush(repoPaths),
    requestPushSelected: () => requestPush(selectedPaths),
    requestPushActive: () => {
      if (activePath) {
        requestPush([activePath]);
      }
    },
    confirmPush,
    publishActive,
    commitActive,
    generateForActive: () => {
      if (activePath) {
        void generateIntoBox(activePath);
      }
    },
    startAiForSelection: () => {
      const paths = selectedPaths.length > 0 ? selectedPaths : activePath ? [activePath] : [];
      void startAiCommit(paths);
    },
    startAiForDirty: (slot: number) => {
      const promptSlot = slot === 1 || slot === 2 || slot === 3 ? slot : 1;
      const prompts = withDefaultPrompts(commitPrompts);
      const prompt = prompts[promptSlot - 1]?.trim() ?? "";
      setSelectedPrompt(promptSlot);
      rememberPrompt(promptSlot);
      if (sharedRef.current) {
        void patchAppSettings({ selectedPrompt: promptSlot }).catch((caught) => setError(messageOf(caught)));
      }
      const paths = repoPaths.filter((path) => statuses[path]?.dirty);
      void startAiCommit(paths, prompt);
    },
    cancelAiReview,
    saveDrafts,
    commitDrafts,
    clearCommitDrafts,
    updateDraft: (path: string, patch: Partial<Pick<AiCommitDraft, "message" | "description">>) => {
      setDrafts((current) => current.map((draft) => (draft.path === path ? { ...draft, ...patch } : draft)));
    },
    toggleDraft: (path: string) => {
      setDrafts((current) =>
        current.map((draft) => (draft.path === path ? { ...draft, include: !draft.include } : draft)),
      );
    },
  };
  return stabilizeWorkspace(workspaceIdentity as { current: typeof next | null }, next);
}

const workspaceIdentity: { current: object | null } = { current: null };

/** Keeps the workspace object identity when only freshly created callbacks changed. */
function stabilizeWorkspace<T extends object>(cache: { current: T | null }, next: T): T {
  const previous = cache.current;
  if (previous) {
    let same = true;
    for (const key of Object.keys(next)) {
      if (typeof next[key as keyof T] === "function") continue;
      if (previous[key as keyof T] !== next[key as keyof T]) {
        same = false;
        break;
      }
    }
    if (same) {
      for (const key of Object.keys(next)) {
        if (typeof next[key as keyof T] === "function") previous[key as keyof T] = next[key as keyof T];
      }
      return previous;
    }
  }
  cache.current = next;
  return next;
}
