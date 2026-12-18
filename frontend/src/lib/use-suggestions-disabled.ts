import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { suggestionIgnored } from "./git-client";
import { projectKey } from "./paths";

// Display only. The provider checks the actual file before sending context.
export function useSuggestionsDisabled(project?: string | null) {
  const [disabledProject, setDisabledProject] = useState<string>();
  useEffect(() => {
    if (!project) return;
    let revision = 0;
    let active = true;
    async function refresh(path: string) {
      const current = ++revision;
      const disabled = await suggestionIgnored({ project: path }).catch(() => false);
      if (active && current === revision) setDisabledProject(disabled ? path : undefined);
    }
    const stop = listen<string>("suggestion-ignore-changed", ({ payload }) => {
      if (active && projectKey(payload) === projectKey(project)) void refresh(project);
    });
    void refresh(project);
    return () => {
      active = false;
      void stop.then(unlisten => unlisten());
    };
  }, [project]);
  return !!project && disabledProject === project;
}
