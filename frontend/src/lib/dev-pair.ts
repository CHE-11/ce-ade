import type { DevPairLaunch } from "../../../types/git";

export let devPair: (DevPairLaunch & { label: string }) | undefined;

/** Names the two windows of `Run Dev Pair`. Pairing itself is the ordinary one. */
export function installDevPair(launch: DevPairLaunch | null) {
  if (import.meta.env.DEV && launch) {
    devPair = { ...launch, label: launch.role === "controller" ? "Dev Controller" : "Dev Agent" };
  }
}
