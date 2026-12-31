"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useInstalledMobileApp } from "../../hooks/useInstalledMobileApp";
import type { Snapshot } from "../../lib/api";
import type { Catalog, Chat, Request } from "../../lib/catalog";
import type { Feed, MobileClient } from "../../lib/hosted";

// The connected shell reads device preferences and viewport state on mount.
const CompanionShell = dynamic(
  () => import("../../components/CompanionShell").then(module => module.CompanionShell),
  { ssr: false },
);

export function initialCatalog(snapshot: Snapshot): Catalog {
  return {
    version: 2,
    canQueue: true,
    seen: 1,
    access: { create: true, send: true, decide: true, stop: true, archive: true },
    canCreateProject: true,
    // Fixture choices stay local to the demo. Connected clients use the desktop catalog.
    providers: snapshot.agents.map(({id}) => ({
      id, label:id, defaultModel:id+"-standard", defaultThinking:"medium",
      models:["Standard","Fast","Pro"].map(label => ({
        id:id+"-"+label.toLowerCase(), label:id+" "+label,
        defaultThinking:label==="Fast" ? "low" : "medium",
      })),
    })),
    thinkingLevels:["Low","Medium","High"].map(label=>({id:label.toLowerCase(),label})),
    results: {},
    reviews: {},
    approvalAsk: {
      model: "demo-review",
      thinking: "medium",
      models: [{ id: "demo-review", label: "Demo review" }],
      ready: true,
    },
    projects: snapshot.projects.map(project => ({
      ...project, agents: snapshot.agents.map(agent => agent.id),
    })),
    chats: snapshot.chats.map(chat => ({
      id: chat.id, segment: chat.id, project: chat.project, agent: chat.agent, title: chat.title,
      updated: chat.updated, messages: chat.messages,
      queue: chat.id === "2" ? [
        { id: "queued-1", provider: null, text: "Check the retry path after reconnect." },
        { id: "queued-2", provider: null, text: "Summarize any remaining event gaps." },
      ] : undefined,
      status: chat.requests.length ? "attention" : chat.status.toLowerCase(),
      stopTurn: chat.status === "Running" ? chat.turn : undefined,
      actions: chat.requests.map(request => ({
        id: request.id, title: request.command, body: request.reason,
        kind: request.questions ? "question" : "approval",
        reason: request.questions ? undefined : "Always Ask: sudo",
        questions: request.questions?.map(q => ({
          id: q.id, question: q.title, multiSelect: q.multiple,
          options: q.options.map(label => ({ label, recommended: false })),
        })),
      })),
    })),
  };
}

export function simulate(previous: Catalog, request: Request, id: string, updated: number) {
  if (request.kind === "read") {
    const chat = previous.chats.find(c => c.id === request.id);
    // An unseen finished chat is published as attention with no pending action.
    if (!chat || chat.status !== "attention" || chat.actions.length) return previous;
    const catalog = structuredClone(previous);
    catalog.chats.find(c => c.id === request.id)!.status = "done";
    return catalog;
  }
  const catalog = structuredClone(previous);
  if (request.kind === "createProject") {
    const name = request.name.trim();
    if (!name) return previous;
    const projectId = "demo-project-" + id;
    const agents = catalog.providers?.map((p) => p.id) ?? catalog.projects[0]?.agents ?? [];
    catalog.projects.unshift({ id: projectId, name, agents });
    catalog.results[id] = projectId;
    return catalog;
  }
  let chat: Chat | undefined;
  if (request.kind === "create") {
    chat = { id, project: request.project, agent: request.agent, title: request.text.slice(0, 64),
      status: "idle", updated, actions: [], messages: [] };
    catalog.chats.unshift(chat);
    catalog.results[id] = id;
  } else {
    chat = catalog.chats.find(c => c.id === request.id);
  }
  if (!chat) return previous;
  if (request.kind === "archive") {
    if (!catalog.access.archive || request.segment !== (chat.segment ?? chat.id) ||
        chat.status === "running" || chat.actions.length) return previous;
    catalog.chats = catalog.chats.filter(c => c.id !== request.id);
    return catalog;
  }
  if ((request.kind === "send" || request.kind === "worktree" || request.kind === "queue") &&
      (request.segment ?? request.id) !== (chat.segment ?? chat.id)) return previous;
  if (request.kind === "queue") {
    if (!catalog.access.send) return previous;
    const item = chat.queue?.find((entry) => entry.id === request.item);
    if (!item) return previous;
    if (request.action === "provider") {
      if (!catalog.access.create || (request.provider !== null &&
          !catalog.projects.find(p => p.id === chat.project)?.agents.includes(request.provider))) return previous;
      item.provider = request.provider;
      return catalog;
    }
    if (request.action !== "cancel" && request.action !== "send") return previous;
    const rest = chat.queue!.filter((entry) => entry.id !== request.item);
    if (rest.length) chat.queue = rest;
    else delete chat.queue;
    chat.updated = updated;
    if (request.action === "cancel") return catalog;
    if (item.provider && item.provider !== chat.agent) {
      chat.agent = item.provider;
      chat.segment = id;
      delete chat.inference;
    }
    const messages = chat.messages ??= [];
    messages.push({ role: "You", text: item.text },
      { role: chat.agent, text: "Demo reply · Your message stayed on this page." });
    delete chat.stopTurn;
    chat.status = chat.actions.length ? "attention" : "done";
    return catalog;
  }
  if (request.kind === "worktree" || request.kind === "create") {
    const project = catalog.projects.find(p=>p.id===chat.project);
    const choice = request.worktree;
    if (choice && "branch" in choice && project) {
      const name = "worktree-"+choice.branch.replaceAll("/","-");
      (project.worktrees ??= []).push({id,name});
      chat.worktree=name;
    } else {
      chat.worktree=choice && "id" in choice ? project?.worktrees?.find(w=>w.id===choice.id)?.name : undefined;
    }
    if (request.kind === "worktree") return catalog;
  }
  chat.updated = updated;
  const messages = chat.messages ??= [];
  if (request.kind === "send" || request.kind === "create" || request.kind === "switchProvider") {
    if (request.kind === "switchProvider") {
      if (request.segment !== chat.segment || !catalog.access.create || chat.actions.length ||
          chat.status === "running" || !catalog.projects.find(p=>p.id===chat.project)?.agents.includes(request.agent)) return previous;
      chat.agent = request.agent;
      chat.segment = id;
      delete chat.inference;
    }
    chat.segment ??= chat.id;
    if (request.kind !== "create" && request.draft && request.draft === chat.draft) {
      chat.draft = "";
      delete chat.draftAttachments;
    }
    if (request.kind === "send" && request.queue && chat.status === "running") {
      (chat.queue ??= []).push({ id, text: request.text, provider: null });
      return catalog;
    }
    if (request.inference) chat.inference = {...request.inference};
    messages.push({ role: "You", text: request.text },
      { role: chat.agent, text: "Demo reply · Your message stayed on this page." });
  } else if (request.kind === "decide") {
    chat.actions = chat.actions.filter(a => a.id !== request.action);
    messages.push({ role: chat.agent, text: "Demo decision recorded. No command was run." });
  } else if (request.kind === "askApproval") {
    catalog.reviews = {
      ...catalog.reviews,
      [id]: "**Verdict:** Unclear\n\nDemo review only. The desktop was not asked, and the command was not run.",
    };
  } else if (request.kind === "stop") {
    delete chat.stopTurn;
    delete chat.queue;
    messages.push({ role: chat.agent, text: "Stopped the demo response." });
  }
  chat.status = chat.actions.length ? "attention" : "done";
  return catalog;
}

export function DemoShell({ snapshot }: { snapshot: Snapshot }) {
  const { active: mobile, installed } = useInstalledMobileApp();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const desktop = "Demo · " + name.trim();
  const [catalogs, setCatalogs] = useState<Record<string, Catalog>>(() => {
    const laptop = initialCatalog(snapshot);
    laptop.access = {create:false,send:false,decide:false};
    delete laptop.providers;
    delete laptop.thinkingLevels;
    laptop.projects = [{ id: "docs", name: "Documentation", agents: ["Codex"] }];
    laptop.chats = [{
      id: "1", project: "docs", title: "Update the setup guide", agent: "Codex",
      updated: snapshot.chats[0].updated, status: "done", actions: [],
      messages: [{ role: "Codex", text: "The guide now covers pairing a second desktop." }],
    }];
    const studio = initialCatalog(snapshot);
    studio.projects[0].repos = [{id:"main",name:"."}];
    studio.projects[0].worktrees = [{id:"navigation",name:"feature/keyboard-navigation-and-screen-reader-support"}];
    studio.chats[0].worktree = studio.projects[0].worktrees[0].name;
    studio.projects.push({id:"docs",name:"Documentation",agents:["Codex"]},
      {id:"platform",name:"Platform engineering and infrastructure automation",agents:["Claude"]});
    studio.chats.push({
      id:"plan",project:"mobile",title:"Review the offline sync plan",agent:"Claude",
      updated:snapshot.chats[0].updated,status:"attention",messages:[],
      actions:[{kind:"plan",id:"review",title:"Review plan",body:"Cache drafts locally and resume after reconnecting.",build:true}],
    });
    for(let i=0;i<36;i++){
      const status=["failure","done","idle","cancelled","done","done"][i%6];
      studio.chats.push({id:"history-"+i,project:i%2?"platform":"ade",
        agent:i%2?"Claude":"Codex",status,actions:[],updated:snapshot.chats[0].updated-(i+1)**2*2400000,
        title:["Check the Windows build","Document deployment","Review keyboard bindings","Inspect release configuration",
          "Improve accessibility for long project names in the conversation sidebar","Update dependencies"][i%6]+" · "+(Math.floor(i/6)+1),
        error:status==="failure"?"Build exited with an error":undefined,messages:[]});
    }
    for (const chat of studio.chats) chat.segment = chat.id;
    studio.chats.find(chat => chat.id === "history-1")!.draft = "Add the rollback steps to the deployment guide.";
    studio.chats.find(chat => chat.id === "history-4")!.status = "attention";
    return { ["Demo · " + snapshot.name]: studio, "Demo · Laptop": laptop };
  });
  const duplicate = Object.hasOwn(catalogs, desktop);
  const [disconnected, setDisconnected] = useState<string[]>([]);
  const [commands, setCommands] = useState<Feed["commands"]>([]);
  const [client] = useState<MobileClient>(() => ({
    async prepare({ device, thread }, request) {
      const id = crypto.randomUUID();
      return Object.assign(async () => {
        if (typeof request === "string") return;
        const updated = Date.now();
        setCatalogs(old => ({ ...old, [device]: simulate(old[device], request, id, updated) }));
        if (request.kind === "read") return;
        setCommands(old => [{ device, thread, id, status: "submitted" }, ...old.slice(0, 127)]);
      }, { id });
    },
  }));
  useEffect(() => {
    if (!Object.keys(catalogs).length) router.replace("/");
  }, [catalogs, router]);
  const feed: Feed = {
    kind: "mobile", me: "demo", online: true, commands,
    peers: Object.keys(catalogs).map(device => ({ device, session: device })),
    threads: Object.entries(catalogs).filter(([device]) => !disconnected.includes(device)).map(([device, catalog]) => ({
      device, thread: snapshot.desktop, surface: "Agent Chat", title: device, messages: [], catalog,
    })),
  };
  return (
    <div className="companion" data-mobile={mobile} data-installed={installed}>
      <CompanionShell feed={feed} client={client} error="" disconnect={async (id) => {
        setDisconnected(old => {
          const ids = id ? [id] : Object.keys(catalogs);
          return [...new Set([...old, ...ids.filter(device => Object.hasOwn(catalogs, device))])];
        });
      }}
        forget={(id) => {
          setCatalogs(old => {
            if (!id) return {};
            if (!Object.hasOwn(old, id)) return old;
            const next = { ...old };
            delete next[id];
            return next;
          });
          setDisconnected(old => id ? old.filter(device => device !== id) : []);
        }}
        reconnect={(id) => {
          setDisconnected(old => id ? old.filter(device => device !== id) : []);
        }}
        onAddDesktop={() => { setName(""); dialog.current?.showModal(); }} />
      <dialog ref={dialog} aria-labelledby="add-demo-title" className="m-auto rounded-xl bg-[var(--bg)] text-[var(--ink)] backdrop:bg-black/40">
        <form className="grid gap-4 p-5" onSubmit={event => {
          event.preventDefault();
          if (!name.trim() || duplicate) return;
          setCatalogs(old => ({ ...old, [desktop]: initialCatalog(snapshot) }));
          dialog.current?.close();
        }}>
          <h2 id="add-demo-title">Add demo desktop</h2>
          <label className="grid gap-2">Desktop name
            <input autoFocus maxLength={40} value={name} onChange={event => setName(event.target.value)} />
          </label>
          {duplicate && <p role="alert">Choose a different desktop name.</p>}
          <div className="flex justify-end gap-3">
            <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
            <button className="primary" disabled={!name.trim() || duplicate}>Add desktop</button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
