import type { LinkTarget } from "../../../types/git";
import { browserOpenExternal } from "./browser-client";
import { normalizeLinkTarget } from "./link-target";
import { useEditor } from "./stores/editor";
import { useSettings } from "./stores/settings";

export function currentLinkTarget(): LinkTarget {
  return normalizeLinkTarget(useSettings.getState().linkTarget);
}

/** Opens an http(s) page, using the Browser setting unless a target is supplied. */
export async function openAppLink(url: string, target = currentLinkTarget()) {
  if (target === "default") {
    await browserOpenExternal(url);
    return;
  }
  const id = useEditor.getState().openBrowser(url);
  if (!id) throw new Error("That link could not be opened in the browser.");
}
