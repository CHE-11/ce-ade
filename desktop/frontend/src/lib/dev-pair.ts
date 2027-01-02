import type { DevPairLaunch, Project } from "../../../types/git";
import { fileName, sameProject } from "./paths";

export let devPair: (DevPairLaunch & { label: string }) | undefined;

/** Keep legacy checkout paths and custom project names; only relabel the default fixture. */
export function devPairProject(project: Project) {
  if (!devPair || !sameProject(project.path, devPair.project) || project.name !== fileName(project.path)) return project;
  const pilot = devPair.role === "pilot";
  if (project.name !== (pilot ? "Controller" : "Agent")) return project;
  return { ...project, name: pilot ? "Pilot" : "Host" };
}

/** Names the two windows of `Run Dev Pair`. Pairing itself is the ordinary one. */
export function installDevPair(launch: DevPairLaunch | null) {
  if (import.meta.env.DEV && launch) {
    devPair = { ...launch, label: launch.role === "pilot" ? "Dev Pilot" : "Dev Host" };
  }
}
