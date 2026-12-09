import { ArrowUp, AtSign, Cpu, FileText, ListPlus, Paperclip, Shield, Square, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AgentPermissionMode } from "../../../../types/git";
import type { QuickOpenHit } from "../../../../types/workbench";
import { cn } from "../../lib/cn";
import { fileName } from "../../lib/paths";
import { useAgents, type SessionState } from "../../lib/stores/agents";
import { activeTabOf, useEditor } from "../../lib/stores/editor";
import { useSettings } from "../../lib/stores/settings";
import { domId } from "../../lib/tree";
import { quickOpen } from "../../lib/workbench-client";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { FileIcon } from "../Editor/FileIcon";

const PERMISSIONS: { mode: AgentPermissionMode; label: string; hint: string }[] = [
  { mode: "approve-reads", label: "Ask for edits", hint: "Reads and searches run. Edits and commands are denied." },
  { mode: "approve-all", label: "Allow all", hint: "The agent can edit files and run commands." },
  { mode: "deny-all", label: "Read only", hint: "Every tool request is denied." },
  { mode: "policy", label: "Custom policy", hint: "Uses the JSON policy from Agent settings." },
];

type Props = {
  project: string | null;
  session: SessionState | null;
  disabled: boolean;
  focusNonce: number;
};

type Mention = { start: number; query: string };

export function AgentComposer({ project, session, disabled, focusNonce }: Props) {
  const [text, setText] = useState("");
  const [mention, setMention] = useState<Mention | null>(null);
  const [hits, setHits] = useState<QuickOpenHit[]>([]);
  const [selected, setSelected] = useState(0);
  const [menu, setMenu] = useState<{ kind: "permission" | "model"; x: number; y: number } | null>(null);
  const [modelDraft, setModelDraft] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const context = useAgents((state) => state.context);
  const agent = useAgents((state) => state.active.agent);
  const agentSettings = useSettings((state) => state.agents);
  const recent = useEditor((state) => state.recent);
  const running = Boolean(session?.running);
  const permission = PERMISSIONS.find((item) => item.mode === agentSettings.permissionMode) ?? PERMISSIONS[0];
  const model = agentSettings.models[agent] ?? "";

  useEffect(() => {
    if (focusNonce > 0) textareaRef.current?.focus();
  }, [focusNonce]);

  useEffect(() => {
    const area = textareaRef.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${Math.min(240, area.scrollHeight)}px`;
  }, [text]);

  useEffect(() => {
    if (!mention || !project) {
      setHits([]);
      return;
    }
    let cancelled = false;
    void quickOpen(project, mention.query, 8, recent.slice(0, 20))
      .then((result) => {
        if (!cancelled) {
          setHits(result);
          setSelected(0);
        }
      })
      .catch(() => {
        if (!cancelled) setHits([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mention, project, recent]);

  const updateMention = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const match = /(^|\s)@([^\s@]*)$/.exec(before);
    setMention(match ? { start: caret - match[2].length - 1, query: match[2] } : null);
  };

  const pickMention = (path: string) => {
    if (!mention) return;
    const area = textareaRef.current;
    const caret = area?.selectionStart ?? text.length;
    const next = `${text.slice(0, mention.start)}@${path} ${text.slice(caret)}`;
    setText(next);
    setMention(null);
    useAgents.getState().addContext({ path, startLine: null, endLine: null, text: null, language: "" });
    window.setTimeout(() => {
      const position = mention.start + path.length + 2;
      area?.focus();
      area?.setSelectionRange(position, position);
    }, 0);
  };

  const send = () => {
    if (!text.trim() || disabled) return;
    useAgents.getState().send(text);
    setText("");
    setMention(null);
  };

  const attachActiveFile = () => {
    const tab = activeTabOf(useEditor.getState());
    if (tab?.kind === "file") useAgents.getState().addContext({ path: tab.path, startLine: null, endLine: null, text: null, language: "" });
  };

  const setPermission = (mode: AgentPermissionMode) => {
    void useSettings.getState().saveAgents({ ...useSettings.getState().agents, permissionMode: mode });
    setMenu(null);
  };

  const queue = session?.queue ?? [];

  return (
    <div id="agent-composer" className="shrink-0 border-t border-zinc-800 bg-zinc-950 p-2">
      {queue.length > 0 ? (
        <ul id="agent-queue" className="mb-1.5 flex flex-col gap-1">
          {queue.map((item) => (
            <li id={domId("agent-queue-item", item.turnId)} key={item.turnId} className="flex items-center gap-1.5 rounded bg-zinc-900 px-2 py-1 text-[11px] text-zinc-400">
              <ListPlus id={domId("agent-queue-icon", item.turnId)} size={11} className="shrink-0" />
              <span id={domId("agent-queue-text", item.turnId)} className="min-w-0 flex-1 truncate">
                Queued: {item.text}
              </span>
              <button
                id={domId("agent-queue-remove", item.turnId)}
                type="button"
                aria-label="Remove from queue"
                onClick={() => useAgents.getState().removeQueued(item.turnId)}
                className="rounded p-0.5 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X id={domId("agent-queue-remove-icon", item.turnId)} size={11} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div id="agent-composer-box" className="relative rounded-lg border border-zinc-700 bg-zinc-900 focus-within:border-zinc-500">
        {context.length > 0 ? (
          <div id="agent-context" className="flex flex-wrap gap-1 px-2 pt-2">
            {context.map((item) => (
              <span id={domId("agent-context-chip", item.id)} key={item.id} className="flex max-w-full items-center gap-1 rounded bg-zinc-800 py-0.5 pr-0.5 pl-1.5 text-[11px] text-zinc-300">
                <FileIcon id={domId("agent-context-icon", item.id)} path={item.path} size={11} />
                <span id={domId("agent-context-label", item.id)} className="truncate font-mono" title={item.path}>
                  {fileName(item.path)}
                  {item.startLine ? `:${item.startLine}${item.endLine && item.endLine !== item.startLine ? `-${item.endLine}` : ""}` : ""}
                </span>
                <button
                  id={domId("agent-context-remove", item.id)}
                  type="button"
                  aria-label={`Remove ${item.path}`}
                  onClick={() => useAgents.getState().removeContext(item.id)}
                  className="rounded p-0.5 text-zinc-500 hover:bg-zinc-700 hover:text-zinc-100"
                >
                  <X id={domId("agent-context-remove-icon", item.id)} size={10} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <textarea
          id="agent-input"
          ref={textareaRef}
          value={text}
          rows={2}
          disabled={disabled}
          spellCheck
          placeholder={disabled ? "Set up acpx to talk to an agent" : running ? "Queue a follow-up…" : `Ask ${agent}… (@ to mention a file)`}
          onChange={(event) => {
            setText(event.target.value);
            updateMention(event.target.value, event.target.selectionStart);
          }}
          onKeyDown={(event) => {
            if (mention && hits.length > 0) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setSelected((current) => (current + (event.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length);
                return;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                pickMention(hits[selected].path);
                return;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                setMention(null);
                return;
              }
            }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send();
            }
          }}
          className="block max-h-60 min-h-[44px] w-full resize-none bg-transparent px-2.5 py-2 text-[13px] text-zinc-100 outline-none placeholder:text-zinc-600 disabled:opacity-50"
        />
        {mention && hits.length > 0 ? (
          <ul id="agent-mentions" role="listbox" className="absolute right-0 bottom-full left-0 mb-1 max-h-56 overflow-auto rounded-md border border-zinc-700 bg-zinc-900 py-1 shadow-2xl">
            {hits.map((hit, index) => (
              <li
                id={domId("agent-mention", hit.path)}
                key={hit.path}
                role="option"
                aria-selected={index === selected}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pickMention(hit.path);
                }}
                className={cn("flex cursor-pointer items-center gap-2 px-2 py-1 text-xs", index === selected ? "bg-sky-500/20 text-zinc-100" : "text-zinc-300")}
              >
                <FileIcon id={domId("agent-mention-icon", hit.path)} path={hit.path} size={12} />
                <span id={domId("agent-mention-name", hit.path)} className="shrink-0">
                  {fileName(hit.path)}
                </span>
                <span id={domId("agent-mention-path", hit.path)} className="truncate text-zinc-500">
                  {hit.path}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <div id="agent-toolbar" className="flex items-center gap-0.5 px-1.5 pb-1.5">
          <ToolbarButton id="agent-mention-button" label="Mention a file" onClick={() => {
            const area = textareaRef.current;
            const caret = area?.selectionStart ?? text.length;
            const next = `${text.slice(0, caret)}${caret > 0 && !/\s$/.test(text.slice(0, caret)) ? " " : ""}@${text.slice(caret)}`;
            setText(next);
            window.setTimeout(() => {
              area?.focus();
              const position = next.length - text.slice(caret).length;
              area?.setSelectionRange(position, position);
              updateMention(next, position);
            }, 0);
          }}>
            <AtSign size={13} />
          </ToolbarButton>
          <ToolbarButton id="agent-attach-file" label="Attach the open file" onClick={attachActiveFile}>
            <Paperclip size={13} />
          </ToolbarButton>
          <button
            id="agent-permission"
            type="button"
            title={permission.hint}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ kind: "permission", x: rect.left, y: rect.top - 150 });
            }}
            className={cn(
              "flex h-6 items-center gap-1 rounded px-1.5 text-[11px] hover:bg-zinc-800",
              permission.mode === "approve-all" ? "text-amber-300" : permission.mode === "deny-all" ? "text-zinc-500" : "text-zinc-400",
            )}
          >
            <Shield id="agent-permission-icon" size={12} />
            {permission.label}
          </button>
          <button
            id="agent-model"
            type="button"
            title="Model for this agent"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setModelDraft(model);
              setMenu({ kind: "model", x: rect.left, y: rect.top - 110 });
            }}
            className="flex h-6 max-w-32 items-center gap-1 rounded px-1.5 text-[11px] text-zinc-400 hover:bg-zinc-800"
          >
            <Cpu id="agent-model-icon" size={12} className="shrink-0" />
            <span id="agent-model-label" className="truncate">
              {model || "Default model"}
            </span>
          </button>
          <div id="agent-toolbar-spacer" className="flex-1" />
          {running ? (
            <button
              id="agent-stop"
              type="button"
              title="Stop (Esc)"
              aria-label="Stop the agent"
              onClick={() => void useAgents.getState().cancel()}
              className="flex size-7 items-center justify-center rounded-md bg-zinc-700 text-zinc-100 hover:bg-zinc-600"
            >
              <Square id="agent-stop-icon" size={11} fill="currentColor" />
            </button>
          ) : null}
          <button
            id="agent-send"
            type="button"
            title={running ? "Queue (Enter)" : "Send (Enter)"}
            aria-label="Send"
            disabled={disabled || !text.trim()}
            onClick={send}
            className="flex size-7 items-center justify-center rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:bg-zinc-800 disabled:text-zinc-600"
          >
            {running ? <ListPlus id="agent-send-icon" size={14} /> : <ArrowUp id="agent-send-icon" size={14} />}
          </button>
        </div>
      </div>
      {menu?.kind === "permission" ? (
        <ContextMenu id="agent-permission-menu" label="Permission mode" x={menu.x} y={menu.y} onClose={() => setMenu(null)} className="w-72">
          {PERMISSIONS.map((item) => (
            <ContextMenuItem
              id={`agent-permission-${item.mode}`}
              key={item.mode}
              icon={<Shield className={item.mode === permission.mode ? "text-sky-400" : undefined} />}
              label={item.label}
              title={item.hint}
              disabled={item.mode === "policy" && !agentSettings.policyJson.trim()}
              onClick={() => setPermission(item.mode)}
            />
          ))}
        </ContextMenu>
      ) : null}
      {menu?.kind === "model" ? (
        <ContextMenu id="agent-model-menu" label="Model" x={menu.x} y={menu.y} onClose={() => setMenu(null)} className="w-64 p-2">
          <label id="agent-model-input-label" htmlFor="agent-model-input" className="mb-1 block text-[11px] text-zinc-500">
            Model id for {agent}. Leave blank for the default.
          </label>
          <input
            id="agent-model-input"
            autoFocus
            value={modelDraft}
            spellCheck={false}
            placeholder="e.g. gpt-5, sonnet"
            onChange={(event) => setModelDraft(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") {
                void useAgents.getState().setModel(modelDraft.trim());
                setMenu(null);
              }
              if (event.key === "Escape") setMenu(null);
            }}
            className="h-7 w-full rounded border border-zinc-700 bg-zinc-950 px-2 text-xs text-zinc-100 outline-none focus:border-sky-500"
          />
          <div id="agent-model-actions" className="mt-2 flex justify-end gap-1">
            <button
              id="agent-model-save"
              type="button"
              onClick={() => {
                void useAgents.getState().setModel(modelDraft.trim());
                setMenu(null);
              }}
              className="flex items-center gap-1 rounded bg-sky-600 px-2 py-1 text-[11px] text-white hover:bg-sky-500"
            >
              <FileText id="agent-model-save-icon" size={11} />
              Save
            </button>
          </div>
        </ContextMenu>
      ) : null}
    </div>
  );
}

function ToolbarButton({ id, label, onClick, children }: { id: string; label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button id={id} type="button" title={label} aria-label={label} onClick={onClick} className="flex size-6 items-center justify-center rounded text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200">
      {children}
    </button>
  );
}
