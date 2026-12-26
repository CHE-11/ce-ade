import { useEffect, useState } from "react";
import { listWorktrees } from "./git-client";
import { sameProject } from "./paths";

const pending = new Map<string, Promise<boolean>>();

export function checkRoot(project: string) {
  const existing = pending.get(project);
  if (existing) return existing;
  const request = listWorktrees(project, ".")
    .then(rows => rows.some(row => row.main && !row.external && !row.missing && sameProject(row.path, project)))
    .catch(() => false)
    .finally(() => pending.delete(project));
  pending.set(project, request);
  return request;
}

// Listing "." checks the folder itself, without walking into child repositories.
export function useWorktreeProject(project: string | null) {
  const [eligible, setEligible] = useState<string | null>(null);
  useEffect(() => {
    if (!project) return;
    let current = true;
    const refresh = () => {
      void checkRoot(project).then(valid => {
        if (current) setEligible(valid ? project : null);
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      window.removeEventListener("focus", refresh);
    };
  }, [project]);
  return !!project && eligible === project;
}
