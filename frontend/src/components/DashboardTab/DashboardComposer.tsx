import { Loader2, Send } from "lucide-react";
import { useState } from "react";
import { startChat } from "../../lib/agent/chat-message";
import { sameProject } from "../../lib/paths";
import { useSettings } from "../../lib/stores/settings";
import { messageOf } from "../../lib/tree";
import { useChatProviders } from "../Agent/useChatProviders";
import { Button } from "../Button";
import { Dialog } from "../Dialogs/Dialog";
import { typeReply, useDashboardState } from "./dashboard-state";
import type { Dashboard } from "./useDashboard";

type Props = { data: Dashboard; projectId: string | null; onClose: () => void; onSent: () => void };
const field = "h-8 min-w-0 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-[13px] text-zinc-200 focus-visible:outline-1 focus-visible:outline-sky-500";

export function DashboardComposer({ data, projectId, onClose, onSent }: Props) {
  const { agents, labelOf } = useChatProviders();
  const preferred = useSettings((state) => state.agents.defaultAgent);
  const [agent, setAgent] = useState(agents.includes(preferred) ? preferred : agents[0] ?? "");
  const [id, setId] = useState(() => {
    if (projectId) return data.projects.find((p) => p.id === projectId)?.id ?? "";
    return data.projects.find((p) => data.liveProject && sameProject(p.path, data.liveProject))?.id ?? data.projects[0]?.id ?? "";
  });
  const project = data.projects.find((p) => p.id === id);
  const key = `new:${id}:${agent}`;
  const draft = useDashboardState((state) => state.replies[key] ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const send = async () => {
    if (!project || busy || !agents.includes(agent) || !draft.trim()) return;
    setBusy(true);
    setError("");
    try {
      await startChat(project.path, agent, draft.trim());
      if (useDashboardState.getState().replies[key] === draft) typeReply(key, "");
      data.reload(project.id);
      onSent();
    } catch (caught) {
      setError(messageOf(caught));
      setBusy(false);
    }
  };
  return (
    <Dialog id="dashboard-compose" title="New chat" open onClose={() => { if (!busy) onClose(); }} panelClassName="max-w-lg">
      <form id="dashboard-compose-form" className="space-y-3" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <div id="dashboard-compose-target" className="grid grid-cols-2 gap-2">
          <select id="dashboard-compose-project" aria-label="Project" title={project?.path} disabled={busy} value={project?.id ?? ""} className={field}
            onChange={(event) => { setId(event.target.value); setError(""); }}>
            {!project ? <option id="dashboard-compose-select-project" value="">Select a project</option> : null}
            {data.projects.map((item) => <option id={"dashboard-compose-project-" + item.id} key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <select id="dashboard-compose-agent" aria-label="Provider" disabled={busy} value={agent} className={field}
            onChange={(event) => { setAgent(event.target.value); setError(""); }}>
            {agents.map((name) => <option id={"dashboard-compose-agent-" + name} key={name} value={name}>{labelOf(name)}</option>)}
          </select>
        </div>
        <textarea
          id="dashboard-compose-prompt"
          autoFocus
          rows={5}
          aria-label="First message"
          placeholder="What should the agent work on?"
          disabled={busy}
          value={draft}
          onChange={(event) => typeReply(key, event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || (!event.ctrlKey && !event.metaKey) || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!event.repeat) void send();
          }}
          className="block max-h-72 min-h-24 w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 p-3 text-[13px] text-zinc-100 placeholder:text-zinc-500 focus-visible:outline-1 focus-visible:outline-sky-500"
        />
        {error || !project || !agents.includes(agent) ? (
          <p id="dashboard-compose-error" role="alert" className="text-xs text-red-300 [overflow-wrap:anywhere]">
            {error || (!project ? "Select a project to continue." : "Choose an enabled provider in Agent settings.")}
          </p>
        ) : null}
        <div id="dashboard-compose-actions" className="flex items-center justify-end gap-2">
          <Button id="dashboard-compose-cancel" size="sm" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button id="dashboard-compose-send" size="sm" variant="primary" type="submit" title="Send (Ctrl+Enter)"
            disabled={busy || !draft.trim() || !project || !agents.includes(agent)}>
            {busy ? <Loader2 id="dashboard-compose-busy" size={13} className="motion-safe:animate-spin" /> : <Send id="dashboard-compose-icon" size={13} />}Send
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
