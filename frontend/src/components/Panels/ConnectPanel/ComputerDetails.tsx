import { computerRepository } from "@/lib/git-client";
import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { ArrowLeft, ChevronRight, Folder, Inbox, Monitor, Unplug } from "lucide-react";
import { Button } from "@/components/Button";
import { Combobox } from "@/components/Combobox";
import { cn } from "@/lib/cn";
import type { Device } from "@/lib/remote/exchange";
import { denied, githubOwner, githubRepository, localRole, maxFiles, maxMiB, permits, roleActions, type Action, type Rule, type Rules } from "@/lib/remote/protocol";
import { connectionLabel, disconnect, exchange, reconnect, useComputers } from "@/lib/stores/remote-computers";
import { showToast } from "@/lib/stores/toasts";

const labels: Record<Action, string> = {
  sendPrompt: "Send chats", receivePrompt: "Receive chats",
  sendFiles: "Send files", receiveFiles: "Receive files",
  sendResponse: "Send replies", receiveResponse: "Receive replies",
};
const field = "h-7 min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-2 focus-visible:outline-sky-500";
const row = "flex min-w-0 flex-wrap items-center justify-between gap-2";
const picker = "w-[136px] text-[12px] font-normal";
type Page = "Access" | "Workspace" | "Connection";
type GitScope = "repository" | "owner" | "owners";

function gitApproval(scope: GitScope, text: string) {
  const input = text.trim();
  if (scope === "repository") {
    const remoteUrl = input.replace(/^github\.com\//i, "https://github.com/");
    if (remoteUrl && !/^(https:\/\/[^@\s?#*]+|(?:ssh:\/\/)?git@[^\s?#*]+)$/.test(remoteUrl)) return null;
    const github = /^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])(.*)$/i.exec(remoteUrl);
    if (github && !githubRepository(github[1].replace(/\/$/, "").replace(/\.git$/, ""))) return null;
    return { remoteUrl, githubOwners: undefined };
  }
  const owners = input.split(",").map(value => value.trim()
    .replace(/^(?:https:\/\/)?github\.com\//i, "").replace(/\/(?:\*)?$/, ""));
  if (owners.length > 64 || !owners.every(githubOwner)) return null;
  const unique = new Set(owners.map(owner => owner.toLowerCase()));
  if (unique.size !== owners.length || (scope === "owner" ? owners.length !== 1 : owners.length < 2)) return null;
  return { remoteUrl: undefined, githubOwners: owners };
}

type Props = {
  device: Device;
  ready: boolean;
  back: (review?: boolean) => void;
};

export function ComputerDetails({ device: d, ready, back }: Props) {
  useComputers(()=>JSON.stringify([exchange.available,d.name,d.muted,d.managed,d.paused,d.revision,exchange.links.has(d.id),
    exchange.history.filter(i=>i.state==="approval").length]));
  const [checks,setChecks] = useState<{id:string;name:string;command:string}[]>([]);
  const approvedChecks = d.check ? [d.check, ...(d.additionalChecks ?? [])] : [];
  const [confirm, setConfirm] = useState(false);
  const [name, setName] = useState(d.name);
  const [gitDraft, setGitDraft] = useState<{scope: GitScope; text: string} | null>(null);
  const savedScope = d.githubOwners === undefined ? "repository" : d.githubOwners?.length === 1 ? "owner" : "owners";
  const savedText = savedScope === "repository" ? d.remoteUrl ?? "" : Array.isArray(d.githubOwners) ? d.githubOwners.join(", ") : "";
  const scope = gitDraft?.scope ?? savedScope;
  const gitText = gitDraft?.text ?? savedText;
  const changed = scope !== savedScope || gitText !== savedText;
  const approval = gitApproval(scope, gitText);
  const offline = !exchange.links.has(d.id);
  const role = localRole(d);
  const controller = role === "Controller";
  const peer = controller ? "Agent" : "Controller";
  const actions = roleActions[role];
  const receivesJobs = permits(d, "receivePrompt");
  const workspace = receivesJobs || permits(d, "receiveFiles") || !!d.workspaceView;
  const missing = !d.inbox ? "Choose an inbox" : receivesJobs && !d.managed && !d.provider ? "Choose a provider" : "";
  const [page, setPage] = useState<Page>(workspace && missing ? "Workspace" : "Access");
  const pages: Page[] = workspace ? ["Access", "Workspace", "Connection"] : ["Access", "Connection"];
  const approvals = exchange.history.filter(item => item.state === "approval").length;
  const presets: Record<string, Partial<Rules>> = {
    "Deny all": {},
    "File drop": { receiveFiles: "allow" },
    "Chats with attachments": controller
      ? {sendPrompt:"allow",receiveResponse:"allow",sendFiles:"allow",receiveFiles:"ask"}
      : {receivePrompt:"allow",sendResponse:"allow",receiveFiles:"allow",sendFiles:"ask"},
    "Chats only": controller ? { sendPrompt: "allow" } : { receivePrompt: "allow" },
    "Chats and replies": controller
      ? { sendPrompt: "allow", receiveResponse: "allow" }
      : { receivePrompt: "allow", sendResponse: "allow" },
  };
  const preset = Object.keys(presets).find(key => actions.every(a => d.rules[a] === (presets[key][a] ?? "deny")));

  function update(patch: Partial<Device>) {
    try { exchange.update(d, patch); return true; }
    catch (error) { showToast(String(error)); return false; }
  }
  async function chooseFolder(key: "project" | "inbox") {
    try {
      const path = await open({ directory: true, multiple: false });
      if (path && path !== d[key]) {setChecks([]); update({ [key]: path, sync:false, check:"",additionalChecks:[],push:false,commit:false });}
    } catch (error) { showToast(String(error)); }
  }
  function navigate(next: Page) {
    setConfirm(false);
    setPage(next);
    document.getElementById("computer-page-" + next)?.focus();
  }
  function cancelRevoke() {
    setConfirm(false);
    requestAnimationFrame(() => document.getElementById("computer-revoke")?.focus());
  }
  return <section id="computer-detail" aria-labelledby="computer-detail-name" className="min-w-0 pb-4"
    onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
      event.stopPropagation();
      if (confirm) cancelRevoke();
      else back();
    }}>
    <div id="computer-detail-nav" className="flex flex-wrap items-center justify-between gap-1 border-b border-zinc-800 py-2">
      <Button id="computer-back" size="sm" variant="ghost" className="-ml-2" title="Back to computers (Esc)"
        aria-keyshortcuts="Escape" onClick={() => back()}><ArrowLeft size={14}/> Back to computers</Button>
      {approvals > 0 && <Button id="computer-review" size="xs" className="text-sky-400" variant="ghost" onClick={() => back(true)}>
        <Inbox size={14}/> Review ({approvals})
      </Button>}
    </div>
    <header id="computer-detail-header" className="flex items-center gap-3 py-4">
      <Monitor size={20} className="shrink-0 text-zinc-400"/>
      <div id="computer-detail-identity" className="min-w-0">
        <h2 id="computer-detail-name" dir="auto" className="text-[14px] font-medium text-zinc-100">{d.name}</h2>
        <p id="computer-detail-status" role="status" className="mt-0.5 flex flex-wrap items-center gap-x-2 text-zinc-400">
          {peer}
          <span id="computer-detail-link" className={cn("flex items-center gap-1.5", !offline && "text-emerald-400")}>
            <span id="computer-detail-dot" className="size-1.5 shrink-0 rounded-full bg-current"/>{connectionLabel(d)}
          </span>
        </p>
      </div>
    </header>
    {!controller && d.managed && <label id="computer-managed-files-label" className="flex items-start gap-2 py-2">
      <input id="computer-managed-files" type="checkbox" checked={d.rules.receiveFiles==="allow" && d.rules.sendFiles==="allow"}
        onChange={e=>{const rule=e.target.checked?"allow":"deny";update({rules:{...d.rules,receiveFiles:rule,sendFiles:rule}});}}/>
      Allow project copies and return changes to this Controller
    </label>}
    {!controller && <section id="computer-trust" className="grid gap-2 border-y border-zinc-800 py-3 text-xs">
      <strong id="computer-trust-title">Controller access</strong>
      <p id="computer-trust-info" className="text-zinc-400">Allow {d.name} to start chats and receive replies using enabled providers in your isolated workspace. File and Git limits still apply.</p>
      <Button id="computer-trust-action" size="sm" disabled={!d.inbox && !d.managed} onClick={()=>update(d.managed?
        {managed:false,rules:{...denied},workspaceView:false,workspaceFiles:false,workspaceHandoff:false}:{managed:true,rules:{...d.rules,receivePrompt:"allow",sendResponse:"allow"},activity:true})}>
        {d.managed?"Turn off Controller access":d.inbox?"Allow Controller access":"Choose an inbox first"}
      </Button>
      {!d.inbox && <Button id="computer-trust-folder" size="sm" onClick={()=>void chooseFolder("inbox")}>Choose workspace inbox</Button>}
    </section>}
    {controller && <label id="computer-muted-label" className="flex gap-2 py-2"><input id="computer-muted" type="checkbox"
      checked={!!d.muted} onChange={e=>update({muted:e.target.checked})}/>Mute notifications from this computer</label>}
    <div id="computer-pages" role="group" aria-label="Computer settings" className="flex gap-1 rounded-lg bg-zinc-900 p-1">
      {pages.map(label => <button id={"computer-page-" + label} key={label} type="button" aria-pressed={page === label}
        className={cn("min-h-7 min-w-0 flex-1 rounded-md px-1 font-medium", page === label
          ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200")}
        onClick={() => navigate(label)}>{label}</button>)}
    </div>
    {page !== "Connection" && <p id="computer-warning" className="pt-3 leading-5 text-zinc-400">
      Changes stop active jobs immediately.
    </p>}
    {page === "Access" && <div id="computer-access" className="grid min-w-0 gap-3 pt-3">
      <div id="computer-preset-row" className={row}>
        <label id="computer-preset-label" htmlFor="computer-preset" className="font-medium">Access preset</label>
        <Combobox id="computer-preset" aria-labelledby="computer-preset-label" value={preset ?? "Custom"}
          className={picker} onValueChange={key => update({ rules: { ...denied, ...presets[key] }, workspaceView:false, workspaceFiles:false, workspaceHandoff:false })}>
          <option id="computer-custom" disabled>Custom</option>
          {Object.keys(presets).map((key, index) => <option id={"computer-preset-" + index} key={key}>{key}</option>)}
        </Combobox>
      </div>
      <p id="computer-preset-note" className="-mt-1 text-zinc-400">Presets replace the permissions below.</p>
      <fieldset id="computer-rules" className="grid min-w-0 gap-2 border-t border-zinc-800 pt-3">
        <legend id="computer-rules-title" className="sr-only">Permissions for this desktop</legend>
        {actions.map(a => <div id={"computer-rule-" + a} key={a} className={row}>
          <label id={"computer-label-" + a} htmlFor={"computer-" + a}>{labels[a]}</label>
          <Combobox id={"computer-" + a} aria-labelledby={"computer-label-" + a} value={d.rules[a]} className={picker}
            onValueChange={value => update({ rules: { ...d.rules, [a]: value as Rule } })}>
            <option id={"computer-" + a + "-deny"} value="deny">Deny</option>
            <option id={"computer-" + a + "-ask"} value="ask">Ask every time</option>
            <option id={"computer-" + a + "-allow"} value="allow">Allow</option>
          </Combobox>
        </div>)}
      </fieldset>
      <fieldset className="grid gap-2 border-t border-zinc-800 pt-2">
        <legend className="font-medium">Linked workspaces</legend>
        {([["workspaceView","Share workspace status and changed paths"],["workspaceFiles","Browse files and read diffs"],["workspaceHandoff","Transfer edits and Git commits"]] as const).map(([key,label])=>
          <label key={key} className="flex items-start gap-2">
            <input id={"computer-"+key} type="checkbox" checked={!!d[key]} disabled={key!=="workspaceView"&&!d.workspaceView}
              onChange={e=>update(key==="workspaceView"&&!e.target.checked?{workspaceView:false,workspaceFiles:false,workspaceHandoff:false}:{[key]:e.target.checked})}/>
            {label}
          </label>)}
        {d.workspaceView&&<p className="text-zinc-400">Choose an inbox outside your repositories. Set file sending and receiving to Allow for the directions you use.
          {!controller&&" Approve one local project and enable Git access using its own origin. Handoffs create isolated copies and may include unpublished history."}</p>}
      </fieldset>
      {permits(d, "sendResponse") && <p id="computer-reply-hint" className="leading-5 text-zinc-300">
        Replies can include file contents even when file sharing is off.
      </p>}
      {workspace && <button id="computer-workspace-link" type="button" onClick={() => navigate("Workspace")}
        className="flex min-w-0 items-center gap-2 rounded-md bg-zinc-900 p-3 text-left hover:bg-zinc-800">
        <Folder size={16} className="shrink-0 text-zinc-400"/>
        <span id="computer-workspace-next" className={cn("min-w-0 flex-1 font-medium", missing && "text-sky-400")}>
          {missing || (receivesJobs ? "Job workspace" : "File inbox")}
          <span id="computer-workspace-summary" className="mt-0.5 block font-normal text-zinc-400">
            {missing ? (receivesJobs ? "Required to run incoming chats." : "Required to receive files.")
              : d.managed?"Managed by Controller":receivesJobs ? ((d.provider === "codex" ? "Codex" : "Claude") + (d.edit ? " · Edits requested" : " · Read only")) : d.inbox}
          </span>
        </span>
        <ChevronRight size={14} className="shrink-0 text-zinc-400"/>
      </button>}
      {(preset === "Deny all" || (controller && permits(d, "sendPrompt"))) &&
        <p id="computer-setup" className="leading-5 text-zinc-400">{preset === "Deny all"
          ? "Nothing is shared yet. Choose a preset or set permissions individually."
          : "To send a chat, select this Agent in the chat composer."}</p>}
    </div>}
    {page === "Workspace" && workspace && <div id="computer-workspace" className="grid min-w-0 gap-3 pt-3">
      <div id="computer-inbox-row" className={row}>
        <h3 id="computer-storage" className="font-medium">{receivesJobs ? "Job inbox" : "File inbox"}</h3>
        <Button id="computer-inbox" size="sm" onClick={() => void chooseFolder("inbox")}><Folder size={14}/>{d.inbox ? "Change folder" : "Choose inbox"}</Button>
      </div>
      <p id="computer-folder" title={d.inbox} tabIndex={0} dir={d.inbox ? "rtl" : undefined}
        className="-mt-2 truncate text-left text-zinc-400 focus:whitespace-normal">{d.inbox || "Choose a folder outside your projects."}</p>
      <details id="computer-limits" className="group">
        <summary id="computer-limits-title" className="flex cursor-pointer list-none items-center gap-1 rounded py-1 text-zinc-300 hover:text-zinc-100">
          <ChevronRight size={14} className="shrink-0 group-open:rotate-90"/> Limits · {d.limit} MiB · {d.count} files
        </summary>
        {(["limit", "count"] as const).map(k => <label id={"computer-label-" + k} key={k} className={cn(row, "mt-2")}>
          {k === "limit" ? "Maximum MiB" : "Maximum files"}
          <input id={"computer-" + k} type="number" className={cn(field, "w-20")} defaultValue={d[k]} min={1} max={k === "limit" ? maxMiB : maxFiles}
            onBlur={e => {
              const n = Number(e.target.value);
              if (e.target.validity.valid && n > 0 && n !== d[k]) update({ [k]: n });
              e.target.value = String(d[k]);
            }}/>
        </label>)}
      </details>
      {(receivesJobs || (!controller && d.workspaceView)) && <>
        {!d.managed && <><div id="computer-provider-row" className={cn(row, "border-t border-zinc-800 pt-3")}>
          <label id="computer-provider-label" htmlFor="computer-provider" className="font-medium">Provider</label>
          <Combobox id="computer-provider" value={d.provider} aria-labelledby="computer-provider-label" className={picker}
            onValueChange={value => update({ provider: value as Device["provider"], edit: false, model:"" })}>
            <option id="computer-disabled" value="">Disabled</option>
            <option id="computer-codex" value="codex">Codex</option>
            <option id="computer-claude" value="claude">Claude</option>
          </Combobox>
        </div>
        {d.provider && <label id="computer-model-label" className="grid gap-1">Model
          <input id="computer-model" key={d.provider} defaultValue={d.model} maxLength={100} placeholder="Agent default" className={field}
            onBlur={e=>{const model=e.target.value.trim();if (model!==(d.model??"")) update({model});}}/>
        </label>}
        </>}
        {(d.managed || d.provider) && <label id="computer-edit-label" className="flex items-start gap-2">
          <input id="computer-edit" type="checkbox" className="mt-0.5" checked={d.edit} onChange={e => update({ edit: e.target.checked })}/>
          Allow edits to the working copy within local limits
        </label>}
        <label id="computer-activity-label" className="flex items-center gap-2">
          <input id="computer-activity" type="checkbox" checked={!!d.activity} onChange={e=>update({activity:e.target.checked})}/>
          Share command summaries with replies
        </label>
        <div id="computer-project-row" className={cn(row, "border-t border-zinc-800 pt-3")}>
          <h3 id="computer-project-title" className="font-medium">Project</h3>
          <div id="computer-workspace-actions" className="flex flex-wrap gap-1">
            <Button id="computer-project" size="sm" onClick={() => void chooseFolder("project")}>{d.project ? "Change project" : "Approve project"}</Button>
            {d.project && <Button id="computer-remove" size="sm" variant="ghost" onClick={() => {setChecks([]);update({ project:null,sync:false,check:"",additionalChecks:[],commit:false,push:false });}}>Clear</Button>}
          </div>
        </div>
        <p id="computer-workspace-info" className="-mt-2 leading-5 text-zinc-400">{d.project ? "Jobs use a filtered copy of " + d.project : "Each job uses its own workspace."}</p>
        <label id="computer-scope-label" className="grid gap-1">Git access
          <select id="computer-scope" className={cn(field, "w-full truncate")} value={scope} onChange={e => {
            const next = e.target.value as GitScope;
            setGitDraft(next === savedScope ? null : { scope: next, text: "" });
          }}>
            <option id="computer-scope-repo" value="repository">Single repository</option>
            <option id="computer-scope-owner" value="owner">All repositories under an owner</option>
            <option id="computer-scope-owners" value="owners">Multiple approved owners</option>
          </select>
        </label>
        <label id="computer-origin-label" className="grid gap-1">
          {scope === "repository" ? "Approved Git origin" : scope === "owner" ? "GitHub owner" : "GitHub owners"}
          <input id="computer-origin" className={field} value={gitText} spellCheck={false} autoComplete="off"
            aria-invalid={!approval} aria-describedby="computer-origin-hint"
            placeholder={scope === "owners" ? "CHE-11, MyOrganisation" : scope === "owner" ? "github.com/CHE-11/*"
              : d.project ? "Use approved project origin" : "github.com/CHE-11/ce-ade"}
            onChange={e => setGitDraft({ scope, text: e.target.value })}/>
        </label>
        <p id="computer-origin-hint" className={cn("-mt-2 text-xs", !approval && gitText ? "text-amber-400" : "text-zinc-400")}>
          {scope === "repository" ? "Use a repository URL without credentials. HTTPS and SSH are supported."
            : !approval && gitText ? scope === "owner" ? "Enter one GitHub owner or github.com/owner/*."
              : "Enter 2–64 distinct GitHub owners, separated by commas."
            : "Includes current and future GitHub repositories for the listed owners. Clones use HTTPS. Checks, commits and pushes require a matching approved project."}
        </p>
        {changed && <div id="computer-git-actions" className="flex flex-wrap items-center gap-2">
          <p id="computer-git-warning" className="w-full text-xs text-zinc-400">Saving stops active jobs and resets Git sync, checks, commit and push permissions.</p>
          <Button id="computer-git-save" size="sm" disabled={!approval} onClick={() => {
            if (!approval || !update({ ...approval, sync:false, check:"", additionalChecks:[], commit:false, push:false })) return;
            setChecks([]);
            setGitDraft(null);
          }}>Save Git access</Button>
          <Button id="computer-git-cancel" size="sm" variant="ghost" onClick={() => setGitDraft(null)}>Cancel</Button>
        </div>}
        <label id="computer-sync-label" className="flex gap-2">
          <input id="computer-sync" type="checkbox" disabled={changed || !approval || !d.inbox || !(d.project || d.remoteUrl || d.githubOwners?.length)}
            checked={!!d.sync} onChange={e=>update({sync:e.target.checked})}/>
          Allow Git workspaces, clones and clean pulls inside this inbox
        </label>
        {!changed && d.sync && d.edit && <>
          <p id="computer-approval-hint" className="text-amber-400">Checks run workspace code on this computer. Only approve trusted repositories and Controllers.</p>
          <Button id="computer-checks" size="xs" disabled={!d.project} onClick={async()=>{
            const rev=d.revision;
            try { const rows=await computerRepository.checks(d.project!); if(rev===d.revision) {setChecks(rows); if(!rows.length) showToast("No standalone check or test in this repository.");} }
            catch(error){showToast(String(error));}
          }}>{d.project ? d.check ? "Review checks (" + approvedChecks.length + ")" : "Choose checks" : "Approve a project for checks"}</Button>
          {checks.map((task,n)=><label id={"computer-task-"+n} className="flex gap-2 break-all" key={task.id}>
            <input id={"computer-task-grant-"+n} type="checkbox" checked={approvedChecks.includes(task.id)} onChange={e=>{
              const ids = e.target.checked ? [...approvedChecks,task.id] : approvedChecks.filter(id=>id!==task.id);
              update({check:ids[0] ?? "",additionalChecks:ids.slice(1),commit:false,push:false});
            }}/>
            {task.name} · {task.command}
          </label>)}
          {!!checks.length && approvedChecks.some(id=>!checks.some(t=>t.id===id)) &&
            <button id="computer-reset-checks" className="text-left text-amber-400" onClick={()=>update({check:"",additionalChecks:[],commit:false,push:false})}>
              Approved checks changed. Clear and approve again
            </button>}
          {!d.managed && <label id="computer-review-label">Review provider
            <select id="computer-reviewer" className={field} value={d.reviewer??""} onChange={e=>update({reviewer:e.target.value})}>
              <option id="computer-review-auto" value="">Same provider</option>
              <option id="computer-review-codex" value="codex">Codex</option>
              <option id="computer-review-claude" value="claude">Claude</option>
            </select>
          </label>}
          <label id="computer-commit-label" className="flex gap-2"><input id="computer-commit" type="checkbox" disabled={!d.check} checked={!!d.commit} onChange={e=>update({commit:e.target.checked,push:false})}/>Commit verified task changes</label>
          <label id="computer-push-label" className="flex gap-2"><input id="computer-push" type="checkbox" disabled={!d.commit} checked={!!d.push} onChange={e=>update({push:e.target.checked})}/>Push verified task branches to origin</label>
        </>}
      </>}
    </div>}
    {page === "Connection" && <div id="computer-management" className="grid min-w-0 gap-4 pt-4">
      <form id="computer-rename" className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1" onSubmit={event => {
        event.preventDefault();
        if (name.trim() && name.trim() !== d.name) update({ name: name.trim() });
        setName(d.name);
      }}>
        <label id="computer-name-label" htmlFor="computer-name-input" className="col-span-full font-medium">{peer} name</label>
        <input id="computer-name-input" className={field} maxLength={40} value={name} onChange={event => setName(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Escape" && name !== d.name) { event.stopPropagation(); setName(d.name); }
          }}/>
        <Button id="computer-save-name" size="sm" type="submit" disabled={!name.trim() || name.trim() === d.name}>Save</Button>
      </form>
      <div id="computer-connection-actions" className={cn(row, "border-t border-zinc-800 pt-3")}>
        <p id="computer-last-seen" className="text-zinc-400">Last connected {new Date(d.lastSeen).toLocaleString()}</p>
        {!controller && !exchange.available ? <p id="computer-disabled">Enable Connect in Computers to allow remote work.</p> :
          offline && !ready ? <p id="computer-start-relay">Connect to the relay first.</p> :
          offline && !controller && !d.paused ? <p id="computer-waiting">Reconnect from the Controller.</p> :
          <Button id="computer-connect" size="sm" onClick={() => {
            try { if (offline) reconnect(d); else disconnect(d); }
            catch (error) { showToast(String(error)); }
          }}>{offline ? controller ? "Reconnect" : "Allow reconnection" : "Disconnect"}</Button>}
      </div>
      <div id="computer-revoke-actions" className="grid gap-2 border-t border-zinc-800 pt-3">
        {confirm ? <>
          <p id="computer-confirm-hint" className="leading-5">Forget {d.name} and stop its jobs? Pair again to restore access. Delivered files stay in place.</p>
          <div id="computer-confirm" className="flex flex-wrap gap-2">
            <Button id="computer-cancel-revoke" autoFocus size="sm" onClick={cancelRevoke}>Cancel</Button>
            <Button id="computer-forget" size="sm" variant="destructive" onClick={() => {
              try { disconnect(d, true); }
              catch (error) { showToast(String(error)); }
            }}>Revoke and forget</Button>
          </div>
        </> : <Button id="computer-revoke" size="sm" variant="ghost" className="-ml-2 justify-self-start text-red-400" onClick={() => setConfirm(true)}>
          <Unplug size={14}/> Revoke access…
        </Button>}
      </div>
    </div>}
  </section>;
}
