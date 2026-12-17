import React from "react";
import { createRoot } from "react-dom/client";
import { CheckoutConflict } from "../src/components/Dialogs/CheckoutConflict";
import { appSettings } from "../src/lib/git-client";
import { useProjects } from "../src/lib/stores/projects";
import { loadWorkspaceState, writeState, readState, flushWorkspaceState } from "../src/lib/workspace-state";

function check(condition, message) {
  if (!condition) throw new Error(message);
}

export async function start({ step, original, copy, moved }) {
  await loadWorkspaceState();
  const settings = await appSettings();
  const get = useProjects.getState;
  get().hydrate(settings.projects, settings.projectGroups, settings.machineGuid);
  const { add, moveToGroup, remove, closeAll } = get();
  const id = readState("test-id", null);
  if (step === "add") {
    const project = await add(original);
    const group = await get().createGroup("Test");
    await moveToGroup(project.id, group.id);
    writeState("test-id", project.id);
    writeState("agent-draft:" + original, "draft");
  } else if (step === "dialog") {
    createRoot(document.body).render(<CheckoutConflict />);
    for (const [choice, path] of [["cancel", copy], ["original", copy], ["switch", copy], ["switch", original], ["copy", copy]]) {
      const pending = add(path).catch(error => {
        if (choice !== "cancel" || !String(error).includes("cancelled")) throw error;
      });
      const button = "checkout-" + choice;
      for (let i = 0; i < 200 && !document.getElementById(button); i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      check(document.getElementById(button), "Missing " + button);
      document.getElementById(button).click();
      const result = await pending;
      if (choice === "cancel") check(!result, "Cancel registered a checkout");
      else if (choice === "copy") check(result.id !== id && !readState("agent-draft:" + copy, null), "Copy shared history");
      else check(result.id === id && result.path === (choice === "original" ? original : path), choice);
    }
  } else {
    if (step === "restore") check(!get().projects.length && !get().groups.length && !get().activeId, "Close All did not persist");
    check((await add(moved)).id === id && !!id, "Identity lost");
    check(readState("agent-draft:" + moved, null) === "draft", "Lost draft");
    if (step === "move") {
      check(get().groups[0]?.projectIds.includes(id), "Group lost");
      await remove(id);
      check(!get().projects.some(p => p.id === id), "Remove failed");
      check((await add(moved)).id === id, "Re-add failed");
      check(!get().groups.some(g => g.projectIds.includes(id)), "Removed membership returned");
      await closeAll();
    } else check(!get().groups.length, "Deleted groups restored");
  }
  await flushWorkspaceState();
}
