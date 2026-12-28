import { fileName, projectKey } from "./paths";

const VAULTS_KEY = "ce-ade.knowledge-vaults";
const VAULT_LIMIT = 10;

/** Opened vault folders, most recent first. Folders may have moved since, so check before opening one. */
export function readRecentVaults(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(VAULTS_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((path): path is string => typeof path === "string" && path !== "") : [];
  } catch {
    return [];
  }
}

/** Moves a vault to the front of the list and returns the new list. */
export function rememberVault(root: string): string[] {
  // Read again, since another window may have opened a vault.
  const next = [root, ...readRecentVaults().filter(path => projectKey(path) !== projectKey(root))].slice(0, VAULT_LIMIT);
  try {
    localStorage.setItem(VAULTS_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota failures. The vault is open either way.
  }
  return next;
}

export function vaultName(path: string) {
  return fileName(path) || path;
}
