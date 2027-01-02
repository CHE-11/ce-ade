import React from "react";
import { createRoot } from "react-dom/client";
import { CheckoutConflict } from "../src/components/Dialogs/CheckoutConflict";
import { appSettings, clearPlanArchive, readPlanSource } from "../src/lib/git-client";
import { AgentPlanDrop, AgentPlan } from "../src/components/Agent/AgentPlan";
import { useAgentComposerAttachments } from "../src/components/Agent/useAgentComposerAttachments";
import { sessionKey, useAgents } from "../src/lib/stores/agents";
import { archiveAgentPlans, listAgentPlans, saveAgentPlan } from "../src/lib/agent-client";
import { useProjects } from "../src/lib/stores/projects";
import { loadWorkspaceState, writeState, readState, flushWorkspaceState } from "../src/lib/workspace-state";

function check(condition, message) {
  if (!condition) throw new Error(message);
}

const target = { agent: "codex", session: "linked" };
const chatKey = sessionKey(target.agent, target.session);
function DropFixture({ project }) {
  const plan = useAgents(state => state.states[chatKey].plan);
  useAgentComposerAttachments({ rootId: "composer", project, target, visible: true, inputRef: React.useRef(null),
    insertPaths() { throw new Error("Plan drop became a one-turn mention"); } });
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => setReady(true), []);
  return <div id="composer" data-agent-composer="" data-ready={ready}>
    {plan ? <AgentPlan id="plan" project={project} markdown={plan.markdown} filename={plan.linkedPath} workMode="ask"
      onReload={() => useAgents.getState().reloadPlan(chatKey)} onDiscard={() => useAgents.getState().editPlan(chatKey, null)} />
      : <AgentPlanDrop id="plan-drop" project={project} chatKey={chatKey} />}
  </div>;
}

async function waitFor(test, message) {
  for (let i = 0; i < 300; i++) {
    if (test()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(message + ": " + (useAgents.getState().notice ?? "timeout"));
}

async function flushPlans() {
  const detail = [];
  window.dispatchEvent(new CustomEvent("flush-chat-layout", { detail }));
  await Promise.all(detail);
}

async function mountComposer(project) {
  const chat = { ...target, name: target.session, key: chatKey, queue: [], items: [], running: null };
  useAgents.setState({ project, states: { [chatKey]: chat }, plansHydratedFor: null, notice: null });
  useAgents.getState().preloadPlans(project, true);
  await waitFor(() => useAgents.getState().plansHydratedFor, "Plans did not hydrate");
  const root = createRoot(document.body);
  root.render(<DropFixture project={project} />);
  return root;
}

export async function start({ step, original, copy, moved }) {
  await loadWorkspaceState();
  const settings = await appSettings();
  const get = useProjects.getState;
  get().hydrate(settings.projects, settings.projectGroups, settings.machineGuid);
  const { add, moveToGroup, remove, closeAll } = get();
  const id = readState("test-id", null);
  const plan = { turnId: "first", markdown: "# Plan: Relink\n- [ ] Verify after moving" };
  if (step === "add") {
    const project = await add(original);
    const group = await get().createGroup("Test");
    await moveToGroup(project.id, group.id);
    writeState("test-id", project.id);
    writeState("agent-draft:" + original, "draft");
    await saveAgentPlan(original, "codex", "main", plan, []);
    const root = await mountComposer(original);
    await waitFor(() => document.querySelector('#composer[data-ready="true"] #plan-drop'), "No plan drop zone");
    const drop = path => document.getElementById("plan-drop").dispatchEvent(new CustomEvent("ce-ade-attach-path", {
      detail: { path, project: original, folder: false },
    }));
    drop(copy + "/outside.md");
    await waitFor(() => useAgents.getState().notice, "Outside plan not rejected");
    check(!useAgents.getState().states[chatKey].plan, "Outside file attached");
    drop("roadmap.md");
    await waitFor(() => document.getElementById("plan-source")?.textContent.includes("roadmap.md"), "Drop failed");
    check(document.getElementById("plan-build").disabled && !document.getElementById("plan-edit").disabled,
      "Ask should allow editing the linked plan but not building it");
    await flushPlans();
    useAgents.getState().editPlan(chatKey, "# Edited\n- [x] First step");
    await flushPlans();
    check((await readPlanSource(original, "roadmap.md")).markdown.startsWith("# Edited"), "Original not edited");
    root.unmount();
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
    const records = await listAgentPlans(moved);
    const record = records.find(item => item.session === "main");
    const link = records.find(item => item.session === target.session)?.active;
    check(link?.linkedPath === "roadmap.md" && link.markdown === "# External change", "Lost link or reused stale text");
    check(record?.project === moved && record.projectKey === id && record.session === "main" &&
      record.active?.turnId === plan.turnId && record.active.markdown === plan.markdown, "Lost the project plan");
    if (step === "move") {
      check(get().groups[0]?.projectIds.includes(id), "Group lost");
      await remove(id);
      check(!get().projects.some(p => p.id === id), "Remove failed");
      check((await add(moved)).id === id, "Re-add failed");
      check(!get().groups.some(g => g.projectIds.includes(id)), "Removed membership returned");
      await closeAll();
    } else {
      check(!get().groups.length, "Deleted groups restored");
      check(await clearPlanArchive(moved) === 0, "Standalone notes treated as managed plans");
      const root = await mountComposer(moved);
      await waitFor(() => document.getElementById("plan-clear"), "No clear action");
      document.getElementById("plan-clear").click();
      await waitFor(() => document.getElementById("plan-confirm"), "No unlink confirmation");
      document.getElementById("plan-confirm").click();
      await waitFor(() => document.getElementById("plan-drop"), "No drop target after unlink");
      await flushPlans();
      root.unmount();
      await archiveAgentPlans(moved, "codex", "main");
      check(!(await listAgentPlans(moved)).length, "Archived plan is still active");
    }
  }
  await flushWorkspaceState();
}
