import type { ModeDefinition } from "../../../types/git";
import { allModes, cloneMode, isBuiltinMode, mergeCatalog, modeOf, validateMode } from "./agent-modes";
import { saveAgentDefaults, useSettings } from "./stores/settings";

export function currentCatalog() {
  return allModes(useSettings.getState().agents.workModes);
}

export async function saveCatalog(next: ModeDefinition[]) {
  const workModes = next.filter((mode) => {
    if (!mode.builtin) return true;
    const baseline = mergeCatalog([]).find((item) => item.id === mode.id);
    return JSON.stringify(mode) !== JSON.stringify(baseline);
  });
  await saveAgentDefaults((agents) => ({ ...agents, workModes }));
}

export async function saveMode(mode: ModeDefinition) {
  const catalog = currentCatalog();
  const error = validateMode(mode, catalog.filter((item) => item.id !== mode.id).map((item) => item.id));
  if (error) throw new Error(error);
  const next = catalog.some((item) => item.id === mode.id)
    ? catalog.map((item) => item.id === mode.id ? mode : item)
    : [...catalog, mode];
  await saveCatalog(next);
}

export async function resetMode(id: string) {
  if (!isBuiltinMode(id)) throw new Error("Only built-in modes can be reset.");
  await saveCatalog(currentCatalog().filter((mode) => mode.id !== id).concat(cloneMode(modeOf(id, []))));
}

export async function deleteMode(id: string) {
  if (isBuiltinMode(id)) throw new Error("Built-in modes can be hidden or reset, not deleted.");
  await saveCatalog(currentCatalog().filter((mode) => mode.id !== id));
}
