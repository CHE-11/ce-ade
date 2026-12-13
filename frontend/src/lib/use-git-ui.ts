import { useEffect, useState } from "react";
import { pullRequestAvailability } from "./pull-requests";
import { useEditor, type DocsSection, type SettingsSection } from "./stores/editor";
import { pathEquals } from "./tree";
import type { useAppUpdate } from "./use-app-update";
import type { useWorkspace } from "./use-workspace";

export type Workspace = ReturnType<typeof useWorkspace>;
export type AppUpdates = ReturnType<typeof useAppUpdate>;

type Phase = "confirm" | "running" | "done";

/** Dialog state for the Source Control features, shared by the side panel, editor tabs, and commands. */
export function useGitUi(workspace: Workspace) {
  const [createRepoOpen, setCreateRepoOpen] = useState(false);
  const [createGistOpen, setCreateGistOpen] = useState(false);
  const [cloneRepoOpen, setCloneRepoOpen] = useState(false);
  const [cloneGistOpen, setCloneGistOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [securityPlanToken, setSecurityPlanToken] = useState(0);
  const [createPrRepo, setCreatePrRepo] = useState<string | null>(null);
  const [branchRepo, setBranchRepo] = useState<string | null>(null);
  const [pullPhase, setPullPhase] = useState<Phase>("confirm");
  const [pushPhase, setPushPhase] = useState<Phase>("confirm");
  const [matchRepo, setMatchRepo] = useState<string | null>(null);
  const [matchWorking, setMatchWorking] = useState(false);

  useEffect(() => {
    if (branchRepo && !workspace.repos.some((repo) => pathEquals(repo.path, branchRepo))) {
      setBranchRepo(null);
    }
  }, [branchRepo, workspace.repos]);

  const busy = workspace.busyAction !== null;
  const activePath = workspace.activePath;
  const activePrs = pullRequestAvailability(workspace.activeStatus);
  const activeOnGithub = workspace.activeStatus?.github === true && !workspace.activeStatus.gist;

  const openBranches = (path: string) => {
    if (busy) return;
    workspace.selectRepo(path, "replace");
    setBranchRepo(path);
  };
  const openMatchRemote = (path: string) => {
    if (!busy) setMatchRepo(path);
  };
  const openPullRequests = (number: number | null, repo = activePath) => {
    if (repo) useEditor.getState().openPrs(repo, number);
  };
  const openGraph = (repo = activePath) => {
    if (repo) useEditor.getState().openGraph(repo);
  };
  const openSettings = (section: SettingsSection) => {
    useEditor.getState().openSettings(section);
  };
  const openDocs = (section: DocsSection) => {
    useEditor.getState().openDocs(section);
  };
  const openCreatePullRequest = () => {
    if (!busy && activePath && activePrs.canCreate) setCreatePrRepo(activePath);
  };

  let pullCount = 0;
  let pushCount = 0;
  let dirtyCount = 0;
  let changedFiles = 0;
  for (const status of Object.values(workspace.statuses)) {
    if (status.dirty) dirtyCount += 1;
    changedFiles += status.staged + status.unstaged + status.untracked;
    if (status.error) continue;
    if (status.behind > 0) pullCount += 1;
    if (status.ahead > 0) pushCount += 1;
  }
  const syncRunning = pullPhase === "running" || pushPhase === "running";
  const syncActivity: "pull" | "push" | null =
    pullPhase === "running"
      ? "pull"
      : pushPhase === "running"
        ? "push"
        : pullPhase === "done" && workspace.pullPaths !== null
          ? "pull"
          : pushPhase === "done" && workspace.pushPaths !== null
            ? "push"
            : null;

  const next = {
    busy,
    createRepoOpen,
    setCreateRepoOpen,
    createGistOpen,
    setCreateGistOpen,
    cloneRepoOpen,
    setCloneRepoOpen,
    cloneGistOpen,
    setCloneGistOpen,
    restoreOpen,
    setRestoreOpen,
    clearOpen,
    setClearOpen,
    publishOpen,
    setPublishOpen,
    securityPlanToken,
    bumpSecurityPlan: () => setSecurityPlanToken((token) => token + 1),
    createPrRepo,
    setCreatePrRepo,
    branchRepo,
    setBranchRepo,
    pullPhase,
    setPullPhase,
    pushPhase,
    setPushPhase,
    matchRepo,
    setMatchRepo,
    matchWorking,
    setMatchWorking,
    openBranches,
    openMatchRemote,
    openPullRequests,
    openGraph,
    openSettings,
    openDocs,
    openCreatePullRequest,
    activePrs,
    activeOnGithub,
    pullCount,
    pushCount,
    dirtyCount,
    changedFiles,
    syncRunning,
    syncActivity,
  };
  return stabilizeUi(uiCache as { current: typeof next | null }, next);
}

const uiCache: { current: object | null } = { current: null };

function stabilizeUi<T extends object>(cache: { current: T | null }, next: T): T {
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

export type GitUi = ReturnType<typeof useGitUi>;
