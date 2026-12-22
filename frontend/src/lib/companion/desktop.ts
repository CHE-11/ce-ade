import type {
  Access,
  Action,
  Bridge,
  Catalog,
  Message,
  Request,
} from "../../../../companion/src/lib/catalog";
import { permitted } from "../../../../companion/src/lib/catalog";
import { useAgents, historyItems, sessionKey, type TranscriptItem } from "../stores/agents";
import { useProjects } from "../stores/projects";
import { useSettings } from "../stores/settings";
import { createChatSession } from "../stores/ai-chat";
import { UNFILED } from "../stores/chat-mode";
import { agentSessions, agentSessionHistory, listAgentPlans, newAgentSession } from "../agent-client";
import { activityKey, chatStatus, pollSessionStatuses } from "../agent-activity";
import { planBuildAction } from "../agent-work-modes";
import { selectableAgents } from "../agent-models";
import { chatLabel } from "../agent-summary";
import { fileName, projectKey, sameProject, newId } from "../paths";
import { chatModeRequest } from "../git-client";
import { aiChatList, aiChatLoad } from "../chat-client";

type Session = ReturnType<typeof createChatSession>;
type Target = {
  path: string;
  agent: string;
  name: string;
  record: string;
  plan?: { turnId: string; markdown: string };
};
const state = useAgents.getState;
async function identity(...parts: unknown[]) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, "0")).join("");
}
function agents() {
  const { customAgents, enabledAgents, agentOrder } = useSettings.getState().agents;
  return selectableAgents(
    [...new Set([...(state().runtime?.builtinAgents ?? []), ...customAgents.map((a) => a.name)])],
    enabledAgents,
    agentOrder,
  );
}
function messages(items: TranscriptItem[], agent: string): Message[] {
  return items.flatMap((item) =>
    item.kind === "user" || item.kind === "message"
      ? [{ role: item.kind === "user" ? "You" : agent, text: item.text }]
      : [],
  );
}
function matches(t: Target, r: { project?: string | null; agent?: string | null; session?: string | null }) {
  return !!r.project && sameProject(t.path, r.project) && r.agent === t.agent && r.session === t.name;
}
const validText = (v: unknown): v is string => typeof v === "string" && !!v.trim() && v.length <= 32000;
function available(t: Target) {
  return useProjects.getState().projects.some((p) => p.path === t.path) && agents().includes(t.agent);
}
async function history(t: Target, limit: number) {
  const live = state().projectSessions(t.path)?.[sessionKey(t.agent, t.name)];
  if (live?.historyLoaded && live.items.length && (live.running || live.items.length >= limit))
    return live.items;
  return historyItems(await agentSessionHistory(t.path, t.agent, t.name, limit, t.record));
}
async function send(t: Target, text: string, active: () => boolean, build = false) {
  if (!validText(text) || !available(t) || !active()) return false;
  const items = await history(t, 100);
  const records = await agentSessions(t.path, t.agent);
  if (
    !records.some((r) => !r.closed && r.name === t.name && r.recordId === t.record) ||
    !available(t) ||
    !active()
  )
    return false;
  if (t.plan) {
    const live = state().projectSessions(t.path)?.[sessionKey(t.agent, t.name)];
    const plan = live
      ? live.plan
      : (await listAgentPlans(t.path)).find((p) => p.session === t.name && p.agent === t.agent)?.active;
    if (!plan || plan.turnId !== t.plan.turnId || plan.markdown !== t.plan.markdown || !active())
      return false;
  }
  return state().remotePrompt(t.path, t.agent, t.name, t.record, text, items, t.plan, build);
}
type Decision = Extract<Request, { kind: "decide" }>;
async function actions(t: Target, respond?: Decision, active = () => false) {
  const list: Action[] = [];
  const store = state();
  for (const r of Object.values(store.pendingPermissions)) {
    if (!matches(t, r)) continue;
    const id = await identity("approval", r);
    list.push({
      id,
      kind: "approval",
      title: r.toolCall?.title || "Approval required",
      body: [r.prompt, r.toolCall?.rawInput ? JSON.stringify(r.toolCall.rawInput, null, 2) : ""]
        .filter(Boolean)
        .join("\n"),
    });
    if (
      respond?.action === id &&
      active() &&
      state().pendingPermissions[r.requestId] === r &&
      (respond.choice === "once" ||
        respond.choice === "deny" ||
        respond.choice === "never" ||
        respond.choice === "alwaysProject" ||
        respond.choice === "alwaysAny")
    ) {
      await state().respondPermission(
        r.turnId,
        r.requestId,
        !["deny", "never"].includes(respond.choice),
        respond.choice,
      );
      return true;
    }
  }
  for (const r of Object.values(store.pendingQuestions)) {
    if (!matches(t, r)) continue;
    const id = await identity("question", r);
    list.push({
      id,
      kind: "question",
      title: r.title || "Answer requested",
      body: "",
      questions: r.questions,
    });
    if (
      respond?.action === id &&
      respond.choice === "answer" &&
      active() &&
      state().pendingQuestions[r.requestId] === r
    ) {
      const answers = r.questions.map((q) => {
        const a = respond.answers?.find((v) => v.id === q.id);
        if (
          !a ||
          !Array.isArray(a.selected) ||
          (!a.selected.length && !validText(a.other)) ||
          (!q.multiSelect && a.selected.length > 1) ||
          a.selected.some((v) => !q.options.some((o) => o.label === v))
        )
          return null;
        return { id: q.id, question: q.question, selected: a.selected, other: a.other };
      });
      if (answers.some((a) => !a)) return false;
      await state().respondQuestion(
        r.requestId,
        answers.filter((a) => a !== null),
      );
      return true;
    }
  }
  if (t.plan) {
    const id = await identity(t.record, t.plan.turnId, t.plan.markdown);
    const live = state().projectSessions(t.path)?.[sessionKey(t.agent, t.name)];
    const build = !live?.running && !planBuildAction(live?.workMode ?? "plan").disabled;
    list.push({ id, kind: "plan", title: "Review plan", body: t.plan.markdown, build });
    if (respond?.action === id && active()) {
      if (respond.choice === "build" && build) return send(t, "Build plan", active, true);
      if (respond.choice === "revise" && validText(respond.text)) return send(t, respond.text, active);
    }
  }
  return respond ? false : list;
}
export function desktopBridge(openSessions: () => Session[]): Bridge {
  const started = Date.now();
  let probed = 0;
  let processes: Awaited<ReturnType<typeof pollSessionStatuses>> = {};
  const watching = new Map<string, { until: number; limit: number }>();
  const results = new Map<string, string>();
  const runners = new Map<string, Session>();
  function watch(id: string, limit = 60) {
    watching.delete(id);
    watching.set(id, { until: Date.now() + 120000, limit });
    if (watching.size > 4) watching.delete(watching.keys().next().value!);
  }
  function result(receipt: string, id: string) {
    results.set(receipt, id);
    watch(id);
    if (results.size > 40) results.delete(results.keys().next().value!);
  }
  function session(id: string) {
    return [...openSessions(), ...runners.values()].find(
      (s) => s.useAiChat.getState().conversation?.id === id && s.useAiChat.getState().phase !== "idle",
    );
  }
  async function ai(
    folder: string,
    project: string,
    id: string,
    text: string,
    receipt: string,
    active: () => boolean,
  ) {
    if (!validText(text) || !active() || (id && session(id))) return false;
    const runner = createChatSession(folder, true);
    const get = runner.useAiChat.getState;
    get().setProject(project);
    if (id) await get().openConversation(id);
    if (
      (id && get().conversation?.id !== id) ||
      !active() ||
      folder !== useSettings.getState().settings?.settingsFolder ||
      (id && session(id))
    )
      return false;
    runner.useAiChat.setState({ editFiles: false });
    runners.set(receipt, runner);
    const stop = runner.useAiChat.subscribe((next) => {
      if (next.conversation && !results.has(receipt)) result(receipt, next.conversation.id);
      if (next.phase === "idle" && !next.turnId) {
        if (next.error) results.set(receipt, "error:" + next.error);
        stop();
        runners.delete(receipt);
        window.dispatchEvent(new Event("companion-chat-changed"));
      }
    });
    void get().sendText(text);
    return true;
  }
  return async (access: Access, active, cmd, receipt = "", scope = { projects: "all", ai: true }) => {
    if (!active() || (cmd && !permitted(access, cmd))) return false;
    if (!state().runtime && !state().runtimeLoading) await state().refreshRuntime();
    const folder = scope.ai === true ? useSettings.getState().settings?.settingsFolder : undefined;
    const catalog: Catalog = {
      version: 2,
      projects: [],
      chats: [],
      ai: !!folder,
      access,
      seen: Math.max(started, Math.floor(Date.now() / 20000) * 20000),
      results: {},
    };
    const enabled = agents();
    const targets = new Map<string, Target>();
    const paths = new Map<string, string>();
    const aiProjects = new Map<string, string>();
    for (const project of useProjects.getState().projects) {
      if (!active()) return false;
      if (project.localPath === false || !project.path) continue;
      if (scope.projects !== "all" && !(Array.isArray(scope.projects) && scope.projects.includes(project.id))) continue;
      const path = project.path;
      const pid = await identity("project", projectKey(path));
      paths.set(pid, path);
      catalog.projects.push({ id: pid, name: project.name || fileName(path), agents: enabled });
      const plans = await listAgentPlans(path).catch(() => []);
      await Promise.all(
        enabled.map(async (agent) => {
          const records = await agentSessions(path, agent).catch(() => []);
          for (const r of records) {
            if (r.closed || r.name.startsWith("synced-")) continue;
            const id = await identity(pid, agent, r.recordId);
            const live = state().projectSessions(path)?.[sessionKey(agent, r.name)];
            const plan = live
              ? live.plan
              : plans.find((p) => p.agent === agent && p.session === r.name)?.active;
            const t = { path, agent, name: r.name, record: r.recordId, plan };
            targets.set(id, t);
            const activity = state().activity[activityKey(path, agent, r.name)];
            const status = live?.running
              ? "running"
              : live?.error
                ? "failure"
                : (chatStatus(activity, processes[activityKey(path, agent, r.name)], false)?.kind ?? "idle");
            const pending = await actions(status === "running" ? { ...t, plan: undefined } : t);
            catalog.chats.push({
              id,
              project: pid,
              agent,
              title: chatLabel(r) || r.name,
              updated: Date.parse(r.lastUsedAt || r.createdAt || "") || 0,
              status,
              stopTurn: access.stop && live?.recordId === r.recordId && !live?.running?.cancelling
                ? live?.running?.turnId : undefined,
              actions: Array.isArray(pending) ? pending : [],
              error: live?.error ?? undefined,
            });
          }
        }),
      );
    }
    if (!cmd && Date.now() - probed > 30000) {
      const check = Array.from(targets.values()).filter(
        (t) => state().activity[activityKey(t.path, t.agent, t.name)]?.activity.kind === "running",
      );
      if (check.length)
        processes = await pollSessionStatuses(
          check.map((t) => ({ project: t.path, agent: t.agent, session: t.name })),
          () => !active(),
        );
      probed = Date.now();
    }
    if (folder) {
      try {
        const { projects } = await chatModeRequest(folder, { kind: "open" });
        for (const project of [UNFILED, ...projects.map((p) => p.id)]) {
          for (const row of await aiChatList(project, folder)) {
            aiProjects.set(row.id, project);
            const live = session(row.id)?.useAiChat.getState();
            catalog.chats.push({
              id: row.id,
              project: "",
              agent: "AI Chat",
              title: row.title,
              updated: row.updatedAt,
              status: live ? "running" : "idle",
              stopTurn: access.stop && live?.turnConversationId === row.id && live.phase !== "stopping"
                ? live.turnId ?? undefined : undefined,
              actions: [],
            });
          }
        }
      } catch {
        catalog.ai = false;
      }
    }
    if (!active()) return false;
    if (cmd) {
      if (cmd.kind === "create") {
        if (!validText(cmd.text) || !access.send) return false;
        if (cmd.project === "")
          return !!folder && catalog.ai && ai(folder, UNFILED, "", cmd.text, receipt, active);
        const path = paths.get(cmd.project);
        if (
          !path ||
          !enabled.includes(cmd.agent) ||
          !useProjects.getState().projects.some((p) => p.path === path)
        )
          return false;
        const name = newId("chat");
        const record = await newAgentSession(path, cmd.agent, name);
        const id = await identity(cmd.project, cmd.agent, record.recordId);
        const t = { path, agent: cmd.agent, name, record: record.recordId };
        if (!active() || !available(t)) return false;
        const ok = state().remotePrompt(path, cmd.agent, name, record.recordId, cmd.text, []);
        if (ok) result(receipt, id);
        return ok;
      }
      const target = targets.get(cmd.id);
      const project = aiProjects.get(cmd.id);
      if (cmd.kind === "stop") {
        if (!cmd.turn || !catalog.chats.some((chat) => chat.id === cmd.id && chat.stopTurn === cmd.turn)) return false;
        if (target && available(target)) {
          const live = state().projectSessions(target.path)?.[sessionKey(target.agent, target.name)];
          if (live?.recordId !== target.record || live.running?.turnId !== cmd.turn || live.running.cancelling) return false;
          await state().stopChat(target.path, target.agent, target.name);
          return true;
        }
        const live = project && session(cmd.id)?.useAiChat.getState();
        if (!live || live.turnConversationId !== cmd.id || live.turnId !== cmd.turn || live.phase === "stopping") return false;
        await live.stop();
        return true;
      }
      if (cmd.kind === "read" && (target || project) && Number.isInteger(cmd.limit)) {
        watch(cmd.id, Math.min(500, Math.max(20, cmd.limit, watching.get(cmd.id)?.limit ?? 0)));
        return true;
      }
      if (cmd.kind === "send") {
        if (target) return send(target, cmd.text, active);
        if (project && folder) return ai(folder, project, cmd.id, cmd.text, receipt, active);
      }
      if (
        cmd.kind === "decide" &&
        target &&
        available(target) &&
        catalog.chats.find((c) => c.id === cmd.id)?.actions.some((a) => a.id === cmd.action)
      ) {
        if (["revise", "build"].includes(cmd.choice) && !access.send) return false;
        return (await actions(target, cmd, () => active() && available(target))) === true;
      }
      return false;
    }
    catalog.results = Object.fromEntries([...results].filter(([, id]) =>
      targets.has(id) || aiProjects.has(id) || (catalog.ai && id.startsWith("error:"))));
    catalog.chats.sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id));
    for (const chat of catalog.chats) {
      const watchInfo = watching.get(chat.id);
      if (!watchInfo || watchInfo.until < Date.now()) continue;
      const { limit } = watchInfo;
      const target = targets.get(chat.id);
      try {
        let lines: Message[] = [];
        if (target) lines = messages(await history(target, limit + 1), target.agent);
        else {
          const live = session(chat.id)?.useAiChat.getState();
          const conversation = live?.conversation ?? (await aiChatLoad(chat.id, folder));
          lines = conversation.messages.map(({ role, text }) => ({ role, text }));
          if (live?.streaming) lines.push({ role: "assistant", text: live.streaming });
        }
        // Leave room for other open conversations and metadata under the server's ciphertext limit.
        let remaining = 240000;
        const encoder = new TextEncoder();
        const page: Message[] = [];
        for (const line of lines.slice(-limit).reverse()) {
          const bytes = encoder.encode(JSON.stringify(line)).length;
          if (bytes > remaining) {
            if (!page.length)
              page.push({ ...line, text: line.text.slice(0, 36000) + "… [Open desktop for full message]" });
            break;
          }
          remaining -= bytes;
          page.unshift(line);
        }
        chat.messages = page;
        chat.more = lines.length >= limit && limit < 500 && page.length === limit;
        if (page.length < Math.min(lines.length, limit))
          chat.error = "Older messages are available on the desktop.";
      } catch {
        chat.error = "History unavailable. Reopen to retry.";
      }
    }
    return catalog;
  };
}
