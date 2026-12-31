import type { DevPair } from "./dev-pair";

export let devPair: DevPair | undefined;

export function installDevPair(pair: DevPair) {
  if (import.meta.env.DEV) devPair = pair;
}
