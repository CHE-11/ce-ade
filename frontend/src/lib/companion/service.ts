import { useSettings } from "../stores/settings";
import { useAgentCatalog } from "../stores/agent-catalog";
import { composerModels, providerModels } from "../agent-models";

function availableModels(id: string) {
  const settings = useSettings.getState().agents;
  const { catalog, advertised } = useAgentCatalog.getState();
  const provider = providerModels(
    id,
    settings.models[id] ?? "",
    catalog[id] ?? [],
    advertised,
  );
  return [
    "Current",
    ...composerModels(provider, settings.hiddenModels?.[id]).catalog.map(
      (m) => m.id,
    ),
  ];
}
const revisions = new WeakMap<object, string>();
function assignment(request: object) {
  let revision = revisions.get(request);
  if (!revision) {
    revision = crypto.randomUUID();
    revisions.set(request, revision);
  }
  return revision;
}
import { reviewPath } from "../agent-edits";
import type { TranscriptItem } from "../stores/agents";

function changes(items: TranscriptItem[], turn: string) {
  const files = [];
  for (const item of items) {
    if (item.kind !== "tool" || item.turnId !== turn) continue;
    for (const d of item.content) {
      if (d.type !== "diff" || !d.path) continue;
      const path = reviewPath(d.path);
      if (!path) continue;
      const prior = d.oldText ?? "",
        next = d.newText ?? "";
      const incomplete = d.oldText === undefined || d.newText === undefined;
      const large = prior.length + next.length > 48000;
      const binary = prior.includes("\0") || next.includes("\0");
      let patch = "";
      if (!incomplete && !large && !binary) {
        const a = prior ? prior.split("\n") : [],
          b = next ? next.split("\n") : [];
        let start = 0,
          end = 0;
        while (start < a.length && start < b.length && a[start] === b[start])
          start++;
        while (
          end < Math.min(a.length, b.length) - start &&
          a[a.length - end - 1] === b[b.length - end - 1]
        )
          end++;
        const x = a.slice(start, a.length - end),
          y = b.slice(start, b.length - end);
        patch = [
          "@@ -" +
            (start + 1) +
            "," +
            x.length +
            " +" +
            (start + 1) +
            "," +
            y.length +
            " @@",
          ...x.map((l) => "-" + l),
          ...y.map((l) => "+" + l),
        ].join("\n");
      }
      files.push({
        path,
        revision: item.id,
        status: d.oldText === null ? "Added" : "Edited",
        patch,
        notice: incomplete
          ? "Incomplete tool snapshot"
          : large
            ? "Open on desktop for large diff"
            : binary
              ? "Binary file"
              : "",
      });
      if (files.length >= 12) return files;
    }
  }
  return files;
}
import { companionControl as control } from "../git-client";
import { agentSessions } from "../agent-client";
import {
  useAgents,
  companionStore,
  historyItems,
  releaseCompanionStores,
  sessionKey,
} from "../stores/agents";
import { useProjects } from "../stores/projects";
import { BUILTIN_AGENTS, agentEnabled } from "../agent-models";
type Command = { id: string; path: string; body: Record<string, unknown> };
type Reply = { commands: Command[]; keys: number; connected: boolean };
const permissions = [
  "once",
  "deny",
  "alwaysProject",
  "alwaysAny",
  "never",
] as const;
let generation = 0;
let url = "";
let timer: ReturnType<typeof setTimeout> | undefined;
export let status = "Off";
export let metadataStatus = "";
let refreshDue = 0;
export async function refreshTrust() {
  refreshDue = Date.now() + 3600000;
  try {
    const meta = await control<{ expiry: string }>("refresh");
    refreshDue = Date.now() + 86400000;
    metadataStatus =
      "Verified " + new Date().toLocaleString() + " · expires " + meta.expiry;
  } catch (e) {
    metadataStatus = String(e);
  }
  return metadataStatus;
}
function chatId(project: string, key: string) {
  const name = "mobile.id." + JSON.stringify([project, key]);
  let id = localStorage.getItem(name);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(name, id);
  }
  return id;
}
type Saved = Awaited<ReturnType<typeof agentSessions>>[number] & {
  agent: string;
};
const catalog = new Map<string, Map<string, Saved>>();
function providers(project: string) {
  const state = companionStore(project).getState();
  return Array.from(
    new Set([
      state.active.agent,
      ...(state.runtime?.builtinAgents ?? BUILTIN_AGENTS),
      ...Object.keys(useAgentCatalog.getState().catalog),
      ...Object.values(state.states).map((c) => c.agent),
    ]),
  ).filter((id) =>
    agentEnabled(id, useSettings.getState().agents.enabledAgents),
  );
}
async function discover(path: string, epoch: number) {
  const rows = new Map<string, Saved>();
  for (const agent of providers(path)) {
    if (epoch !== generation) return;
    for (const r of await agentSessions(path, agent).catch(() => [])) {
      if (!r.closed) rows.set(sessionKey(agent, r.name), { ...r, agent });
    }
  }
  if (epoch === generation) catalog.set(path, rows);
}
function messages(items: TranscriptItem[], agent: string) {
  return items.flatMap((i) =>
    i.kind === "user" || i.kind === "message"
      ? [
          {
            id: i.id,
            role: i.kind === "user" ? "You" : agent,
            text: i.text.slice(0, 12000),
          },
        ]
      : i.kind === "tool"
        ? [
            {
              id: i.id,
              role: "Tool",
              text:
                i.title +
                " · " +
                i.status +
                "\n" +
                i.content
                  .flatMap((part) =>
                    part.type === "content" && part.content?.type === "text"
                      ? [part.content.text]
                      : [],
                  )
                  .join("\n")
                  .slice(0, 4000),
            },
          ]
        : [],
  );
}
const updates = new WeakMap<object, number>();
function projectState(project: string) {
  const state = companionStore(project).getState();
  const desktop = useAgents.getState();
  if (state === desktop) return state;
  const states = { ...state.states };
  for (const [key, session] of Object.entries(
    desktop.projectSessions(project) ?? {},
  )) {
    if (
      session.running ||
      !states[key] ||
      (!states[key].running && session.items.length > states[key].items.length)
    )
      states[key] = session;
  }
  return {
    ...state,
    states,
    pendingPermissions: {
      ...desktop.pendingPermissions,
      ...state.pendingPermissions,
    },
    pendingQuestions: {
      ...desktop.pendingQuestions,
      ...state.pendingQuestions,
    },
  };
}

function snapshot(project: string) {
  const state = projectState(project);
  const agents = providers(project);
  const projectId = chatId(project, "");
  const saved = catalog.get(project);
  return {
    version: 1,
    name: new URL(url).hostname.split(".")[0],
    projects: [{ id: projectId, name: project.split(/[\\/]/).pop() }],
    agents: agents.map((id) => ({
      id,
      models: availableModels(id),
      modes: ["Current", "plan", "agent", "ask", "debug"],
      steer: true,
      cancel: true,
    })),
    chats: Object.values(state.states)
      .filter((c) => agents.includes(c.agent))
      .map((c) => {
        const turn = c.running?.turnId ?? c.items.at(-1)?.turnId ?? "";
        const user = c.items.find((i) => i.kind === "user");
        const tool = c.items.at(-1);
        const result = [...c.items]
          .reverse()
          .find((i) => i.kind === "result" && i.turnId === turn);
        const outcome = result?.kind === "result" ? result.result.status : null;
        const prompt = [...c.items]
          .reverse()
          .find((i) => i.kind === "user" && i.turnId === turn);
        const started =
          c.running?.startedAt ??
          (prompt?.kind === "user" ? prompt.at : Date.now());
        const updated =
          updates.get(c) ??
          (result?.kind === "result"
            ? started + result.durationMs
            : Date.now());
        updates.set(c, updated);
        const matches = (r: {
          turnId: string | null;
          project?: string | null;
          agent?: string | null;
          session?: string | null;
        }) =>
          !!c.running &&
          (!r.project || r.project === project) &&
          (!r.agent || r.agent === c.agent) &&
          (!r.session || r.session === c.name) &&
          (r.turnId
            ? r.turnId === turn
            : r.project === project &&
              r.agent === c.agent &&
              r.session === c.name);
        const requests = [
          ...Object.values(state.pendingPermissions)
            .filter(matches)
            .map((p) => ({
              id: p.requestId,
              revision: assignment(p),
              command: p.toolCall?.title || p.prompt,
              reason: p.prompt,
              paths: [],
              decisions: permissions,
            })),
          ...Object.values(state.pendingQuestions)
            .filter(matches)
            .map((q) => ({
              id: q.requestId,
              revision: assignment(q),
              questions: q.questions.map((i) => ({
                id: i.id,
                title: i.question,
                options: i.options.map((o) => o.label),
                multiple: i.multiSelect,
                custom: true,
              })),
              command: q.title || "Question",
              reason: "",
              paths: [],
              decisions: [],
              cancel: true,
            })),
        ];
        return {
          id: chatId(project, c.key),
          project: projectId,
          agent: c.agent,
          title: user?.kind === "user" ? user.text.slice(0, 90) : c.name,
          turn,
          status: requests.length
            ? "Waiting"
            : c.running
              ? "Running"
              : outcome === "cancelled"
                ? "Cancelled"
                : c.error || (outcome && outcome !== "done")
                  ? "Failed"
                  : c.items.length
                    ? "Completed"
                    : "Idle",
          activity:
            (c.queue.length ? c.queue.length + " queued" : "") ||
            c.error ||
            requests[0]?.command ||
            (tool?.kind === "tool"
              ? tool.title
              : c.running
                ? "Working…"
                : "Ready"),
          started: Math.min(started, updated),
          updated,
          historyCursor: saved?.has(c.key) || c.recordId ? "latest" : undefined,
          messages: messages(c.items.slice(-80), c.agent),
          requests,
          files: changes(c.items, turn),
          plan: c.items
            .filter((i) => i.kind === "plan" && i.turnId === turn)
            .flatMap((i) =>
              i.kind === "plan"
                ? i.entries.map(
                    (entry) =>
                      "- [" +
                      (entry.status === "completed" ? "x" : " ") +
                      "] " +
                      entry.content,
                  )
                : [],
            )
            .join("\n"),
        };
      }),
  };
}

function combined(paths: string[]) {
  const parts = paths.map(snapshot);
  const chats = parts.flatMap((p) => p.chats);
  const known = new Set(chats.map((c) => c.id));
  const agents = Array.from(
    new Map(parts.flatMap((p) => p.agents).map((a) => [a.id, a])).values(),
  );
  for (const path of paths)
    for (const [key, r] of catalog.get(path) ?? []) {
      const id = chatId(path, key);
      if (known.has(id) || !agents.some((a) => a.id === r.agent)) continue;
      const updated = Date.parse(r.lastUsedAt ?? "") || 0;
      chats.push({
        id,
        project: chatId(path, ""),
        agent: r.agent,
        title: r.title || r.name,
        turn: "",
        status: "Idle",
        activity: "Saved",
        started: updated,
        updated,
        historyCursor: "latest",
        messages: [],
        requests: [],
        files: [],
        plan: "",
      });
    }
  return {
    ...parts[0],
    projects: parts.flatMap((p) => p.projects),
    agents,
    chats,
  };
}
async function apply(project: string, { path, body, id: receipt }: Command) {
  const store = companionStore(project);
  let state = store.getState();
  const source = snapshot(project);
  const [kind, id, action] = path.split("/");
  if (
    kind === "chats" &&
    !id &&
    body.project === chatId(project, "") &&
    typeof body.agent === "string" &&
    source.agents.some((a) => a.id === body.agent)
  ) {
    const mode = body.mode,
      model = body.model;
    if (
      mode !== "Current" &&
      mode !== "plan" &&
      mode !== "agent" &&
      mode !== "ask" &&
      mode !== "debug"
    )
      return null;
    if (
      typeof model !== "string" ||
      !availableModels(body.agent).includes(model)
    )
      return null;
    const name = state.createSession(body.agent, undefined, true);
    if (name) {
      const target = { agent: body.agent, session: name };
      if (mode !== "Current") state.setWorkMode(mode, target);
      if (model !== "Current") await state.setModel(model, target);
    }
    return name ? { id: chatId(project, sessionKey(body.agent, name)) } : null;
  }
  const targetId = kind === "chats" ? id : body.chat;
  const saved = Array.from(catalog.get(project) ?? []).find(
    ([k]) => chatId(project, k) === targetId,
  )?.[1];
  const desktop = useAgents.getState();
  const external = Object.values(desktop.projectSessions(project) ?? {}).find(
    (c) => c.running && chatId(project, c.key) === targetId,
  );
  if (external && desktop !== state && action !== "history") {
    if (action === "messages") return null;
    state = desktop;
  }
  if (
    saved &&
    kind === "chats" &&
    action === "messages" &&
    !state.states[sessionKey(saved.agent, saved.name)]
  ) {
    await state.prepareSession(saved.agent, saved.name);
    state = store.getState();
    if (
      state.project !== project ||
      !(await control<boolean>("pending", { id: receipt })) ||
      store.getState().project !== project
    )
      return null;
    state = store.getState();
  }
  const c =
    external ??
    Object.values(state.states).find(
      (c) => chatId(project, c.key) === (kind === "chats" ? id : body.chat),
    );
  if (
    kind === "chats" &&
    action === "history" &&
    typeof body.cursor === "string"
  ) {
    const record = c?.recordId || saved?.recordId;
    const target = c ?? saved;
    if (!target || !record) return null;
    if (!providers(project).includes(target.agent)) return null;
    const page = await control<{ cursor?: string; entries: unknown[] }>(
      "history",
      {
        project: scope,
        path: project,
        agent: target.agent,
        name: target.name,
        record,
        cursor: body.cursor,
      },
    );
    return {
      messages: messages(historyItems(page), target.agent),
      cursor: page.cursor,
    };
  }
  if (!c) return null;
  const row = snapshot(project).chats.find(
    (r) => r.id === chatId(project, c.key),
  );
  if (!row) return null;
  const target = { agent: c.agent, session: c.name };
  if (kind === "turns" && action === "cancel" && c.running?.turnId === id) {
    await state.stopChat(project, c.agent, c.name);
    return {};
  }
  if (
    row.turn !== body.turn &&
    !(
      saved &&
      !body.turn &&
      row.turn === "history" &&
      !c.running &&
      action === "messages"
    )
  )
    return null;
  if (
    kind === "chats" &&
    action === "messages" &&
    c.historyLoaded &&
    typeof body.text === "string" &&
    body.text.trim() &&
    body.text.length <= 32000
  ) {
    state.send(body.text, target);
    return {};
  }
  const request = row.requests.find((r) => r.id === id);
  if (!request || request.revision !== body.revision) return null;
  if (kind === "approvals" && !("questions" in request)) {
    const decision = permissions.find((p) => p === body.decision);
    const pending = Object.values(state.pendingPermissions).find(
      (p) => p.requestId === id,
    );
    if (!pending || !decision) return null;
    await state.respondPermission(
      pending.turnId,
      id,
      decision !== "deny" && decision !== "never",
      decision,
    );
    return {};
  }
  if (kind === "questions" && "questions" in request) {
    const answers =
      body.cancelled === true
        ? []
        : request.questions.map((q) => {
            const a =
              Array.isArray(body.answers) &&
              body.answers.find((a) => a.id === q.id);
            if (
              !a ||
              !Array.isArray(a.selected) ||
              a.selected.some((v: string) => !q.options.includes(v)) ||
              (!q.multiple && a.selected.length > 1) ||
              typeof a.text !== "string" ||
              (!a.text.trim() && !a.selected.length)
            )
              throw Error("Invalid answer");
            return {
              id: q.id,
              question: q.title,
              selected: a.selected,
              other: a.text,
            };
          });
    await state.respondQuestion(
      id,
      answers,
      body.cancelled === true,
      typeof body.note === "string" ? body.note : null,
    );
    return {};
  }
  return null;
}

let scope = "";
export function running() {
  return !!scope;
}
export async function stop() {
  generation++;
  clearTimeout(timer);
  if (scope) await control("stop");
  scope = "";
  catalog.clear();
  releaseCompanionStores([]);
  status = "Off";
}
export async function run(origin: string, paths: string[]) {
  if (scope || !paths.length)
    throw Error("Disable mobile chat first and select at least one project.");
  const epoch = ++generation;
  const key = crypto.randomUUID();
  url = origin;
  await control("start", { origin, project: key, paths });
  scope = key;
  let previous = "";
  let nextScan = 0;
  async function sync() {
    if (generation !== epoch) return;
    try {
      if (
        paths.some(
          (path) =>
            !useProjects
              .getState()
              .projects.some((p) => p.localPath && p.path === path),
        )
      )
        throw Error("A shared project is unavailable. Review mobile access.");
      if (Date.now() > refreshDue) void refreshTrust();
      if (Date.now() > nextScan) {
        nextScan = Date.now() + 60000;
        for (const path of paths) void discover(path, epoch);
      }
      const data = combined(paths);
      const encoded = JSON.stringify(data);
      const reply = await control<Reply>("sync", {
        project: key,
        snapshot: previous === encoded ? null : data,
      });
      previous = encoded;
      status = reply.connected ? "Signed in" : "Waiting for sign-in";
      for (const command of reply.commands) {
        if (epoch !== generation) return;
        const id = command.path.startsWith("chats/")
          ? command.path.split("/")[1]
          : command.body.chat;
        const target =
          command.path === "chats"
            ? command.body.project
            : data.chats.find((c) => c.id === id)?.project;
        const path = paths.find((p) => chatId(p, "") === target);
        if (
          !(await control<boolean>("pending", { id: command.id })) ||
          epoch !== generation
        )
          continue;
        const result = path
          ? await apply(path, command).catch(() => null)
          : null;
        if (epoch === generation)
          await control("sync", { project: key, reply: command.id, result });
      }
      if (epoch === generation) timer = setTimeout(sync, 500);
    } catch (e) {
      if (epoch === generation) {
        await stop();
        status = String(e);
      }
    }
  }
  await sync();
}
