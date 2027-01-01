import type { LinkTarget } from "../../../types/git";

/** A missing or retired value opens links in the editor. */
export function normalizeLinkTarget(value: unknown): LinkTarget {
  return value === "default" ? "default" : "internal";
}
