import { Combobox } from "@/components/Combobox";
import { SettingsSwitch } from "./SettingsSwitch";
import { Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import type { DiscoveredMcpServer, McpAvailability, McpPair, McpServer, McpTransport } from "../../../../types/git";
import { cn } from "../../lib/cn";
import { usePlugins } from "@/lib/stores/plugins";
import { useContext } from "react";
import { SettingsActions } from "@/lib/settings-window";
import { discoverMcpServers } from "../../lib/git-client";
import { lspDetect } from "../../lib/workbench-client";
import { Button } from "../Button";
import { joinCommand, splitCommand } from "./AgentSettings";

export type McpServerDraft = {
  key: string;
  name: string;
  enabled: boolean;
  transport: McpTransport;
  command: string;
  envText: string;
  url: string;
  headersText: string;
};

const MAX_MCP_SERVERS = 40;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ENV_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const HEADER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const inputClass =
  "h-8 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";
const labelClass = "mb-1 block text-xs text-zinc-400";
const areaClass =
  "w-full resize-y rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50";

const TRANSPORTS: { id: McpTransport; label: string }[] = [
  { id: "stdio", label: "Local command" },
  { id: "http", label: "HTTP" },
  { id: "sse", label: "SSE" },
];

function emptyMcpDraft(): McpServerDraft {
  return {
    key: crypto.randomUUID(),
    name: "",
    enabled: true,
    transport: "stdio",
    command: "",
    envText: "",
    url: "",
    headersText: "",
  };
}

export function mcpDraftFrom(servers: readonly McpServer[] | undefined): McpServerDraft[] {
  return (servers ?? []).map((server) => ({
    key: server.id || crypto.randomUUID(),
    name: server.name,
    enabled: server.enabled,
    transport: server.transport,
    command: server.command ? joinCommand([server.command, ...server.args]) : "",
    envText: formatPairs(server.env, "="),
    url: server.url,
    headersText: formatPairs(server.headers, ": "),
  }));
}

/** Checks the draft and turns it back into saved servers. Returns an error for the first problem. */
export function mcpSettingsFromDraft(draft: readonly McpServerDraft[]): { servers: McpServer[] } | { error: string } {
  if (draft.length > MAX_MCP_SERVERS) return { error: `MCP settings hold at most ${MAX_MCP_SERVERS} servers.` };
  const names = new Set<string>();
  const servers: McpServer[] = [];
  for (const server of draft) {
    const name = server.name.trim();
    if (!NAME_PATTERN.test(name)) {
      return { error: name ? `"${name}" is not a valid MCP server name. Use letters, numbers, dots, dashes, or underscores.` : "Enter a name for each MCP server." };
    }
    const key = name.toLowerCase();
    if (names.has(key)) return { error: `Two MCP servers are named "${name}".` };
    names.add(key);
    const built = serverFromDraft(server, name);
    if ("error" in built) return built;
    servers.push(built.server);
  }
  return { servers };
}

function serverFromDraft(server: McpServerDraft, name: string): { server: McpServer } | { error: string } {
  const argv = splitCommand(server.command);
  const command = argv[0] ?? "";
  const args = argv.slice(1);
  const env = parseLines(server.envText, "=", "Environment", ENV_PATTERN);
  if ("error" in env) return env;
  const headers = parseLines(server.headersText, ":", "Header", HEADER_PATTERN);
  if ("error" in headers) return headers;
  const url = server.url.trim();
  if (server.transport === "stdio") {
    if (!command) return { error: `Enter the command that starts "${name}".` };
    if (command.length > 1024 || args.some((arg) => arg.length > 1024)) return { error: `"${name}" has a command or argument that is too long.` };
  } else if (!isHttpUrl(url)) {
    return { error: `"${name}" needs an http or https URL.` };
  }
  const id = NAME_PATTERN.test(server.key) && server.key.length <= 40 ? server.key : crypto.randomUUID();
  return {
    server: {
      id,
      name,
      enabled: server.enabled,
      transport: server.transport,
      command,
      args,
      env: env.pairs,
      url,
      headers: headers.pairs,
    },
  };
}

function parseLines(text: string, separator: "=" | ":", label: string, pattern: RegExp): { pairs: McpPair[] } | { error: string } {
  const pairs: McpPair[] = [];
  const names = new Set<string>();
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith("#")) continue;
    const at = separator === ":" ? line.search(/[:=]/) : line.indexOf("=");
    if (at <= 0) return { error: `${label} line ${index + 1} should look like ${separator === ":" ? "Name: value" : "NAME=value"}.` };
    const name = line.slice(0, at).trim();
    const value = line.slice(at + 1).trim();
    if (!pattern.test(name)) return { error: `"${name}" is not a valid ${label.toLowerCase()} name.` };
    if (value.length > 8192) return { error: `${label} ${name} is too long.` };
    const key = name.toLowerCase();
    if (names.has(key)) return { error: `${label} ${name} is listed twice.` };
    names.add(key);
    pairs.push({ name, value });
  }
  if (pairs.length > 40) return { error: `An MCP server can have at most 40 ${label.toLowerCase()} entries.` };
  return { pairs };
}

function formatPairs(pairs: readonly McpPair[] | undefined, separator: string) {
  return (pairs ?? []).map((pair) => `${pair.name}${separator}${pair.value}`).join("\n");
}

function isHttpUrl(url: string) {
  return /^https?:\/\//i.test(url) && url.length <= 2000 && !/[\u0000-\u001f]/.test(url);
}

type McpSettingsProps = {
  busy: boolean;
  value: McpServerDraft[];
  error: string | null;
  onChange: (servers: McpServerDraft[]) => void;
  onSubmit: () => void;
};

export const McpSettings = memo(function McpSettings({ busy, value, error, onChange, onSubmit }: McpSettingsProps) {
  const send = useContext(SettingsActions);
  const plugins = usePlugins(state => state.items);
  const [listedStatus, setListedStatus] = useState<Record<string, { availability: McpAvailability; detail: string }>>({});
  const update = (key: string, patch: Partial<McpServerDraft>) => {
    onChange(value.map((server) => (server.key === key ? { ...server, ...patch } : server)));
  };

  const importJson = (text: string) => {
    const imported = serversFromImport(text);
    if ("error" in imported) return imported.error;
    const merged = mergeServers(value, imported.servers);
    if (merged.length > MAX_MCP_SERVERS) return `MCP settings hold at most ${MAX_MCP_SERVERS} servers.`;
    onChange(merged);
    return null;
  };

  const addDiscovered = (servers: readonly DiscoveredMcpServer[]) => {
    const merged = mergeServers(value, servers.map(draftFromDiscovered));
    if (merged.length > MAX_MCP_SERVERS) return `MCP settings hold at most ${MAX_MCP_SERVERS} servers.`;
    onChange(merged);
    return null;
  };

  return (
    <form
      id="settings-panel-mcp"
      role="tabpanel"
      aria-labelledby="settings-tab-mcp"
      className="mt-4 flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
        <p id="mcp-settings-intro" className="text-sm text-zinc-300">
        ce-ade sends enabled servers to the agent. A project entry in .ce-ade/mcp.json overrides the same name here. Environment values and headers are saved in ce-ade.json. Start a new session to apply changes.
      </p>

      <section id="mcp-settings-servers" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
        <div id="mcp-settings-servers-header" className="flex items-center justify-between gap-2">
          <h3 id="mcp-settings-servers-heading" className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
            Servers supplied by ce-ade
          </h3>
          <Button id="mcp-settings-add" size="xs" type="button" disabled={busy || value.length >= MAX_MCP_SERVERS} onClick={() => onChange([...value, emptyMcpDraft()])}>
            <Plus id="mcp-settings-add-icon" size={12} />
            Add server
          </Button>
        </div>
        <p id="mcp-settings-servers-hint" className="mt-1 text-xs text-zinc-500">
          A local server is a program on PATH. HTTP and SSE servers are URLs the agent connects to. Turning a server off keeps it here without sending it.
        </p>
        {value.length === 0 ? (
          <p id="mcp-settings-empty" className="mt-3 text-xs text-zinc-600">
            No MCP servers.
          </p>
        ) : (
          <ul id="mcp-settings-list" className="mt-3 flex flex-col gap-2">
            {value.map((server) => (
              <li id={`mcp-settings-server-${server.key}`} key={server.key} className="flex flex-col gap-2 rounded-md border border-zinc-800 p-2">
                <div id={`mcp-settings-server-${server.key}-row`} className="flex items-center gap-2">
                  <label id={`mcp-settings-server-${server.key}-enabled-label`} className="flex shrink-0 items-center gap-1.5 text-xs text-zinc-300">
                    <SettingsSwitch
                      id={`mcp-settings-server-${server.key}-enabled`}
                      checked={server.enabled}
                      disabled={busy}
                      onChange={(event) => update(server.key, { enabled: event.target.checked })}
                    />
                    On
                  </label>
                  <input
                    id={`mcp-settings-server-${server.key}-name`}
                    aria-label="Server name"
                    value={server.name}
                    disabled={busy}
                    spellCheck={false}
                    placeholder="Name, e.g. github"
                    onChange={(event) => update(server.key, { name: event.target.value })}
                    className={inputClass}
                  />
                  <Combobox
                    id={`mcp-settings-server-${server.key}-transport`}
                    aria-label="Transport"
                    value={server.transport}
                    disabled={busy}
                    onValueChange={picked => update(server.key, { transport: picked as McpTransport })}
                    className="w-40 shrink-0"
                  >
                    {TRANSPORTS.map((item) => (
                      <option id={`mcp-settings-server-${server.key}-transport-${item.id}`} key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </Combobox>
                  {listedStatus[server.key] ? (
                    <span
                      id={`mcp-settings-server-${server.key}-found`}
                      title={listedStatus[server.key].detail}
                      className={cn("shrink-0 text-[11px]", availabilityClass(listedStatus[server.key].availability))}
                    >
                      {availabilityLabel(listedStatus[server.key].availability)}
                    </span>
                  ) : null}
                  <button
                    id={`mcp-settings-server-${server.key}-remove`}
                    type="button"
                    aria-label={`Remove ${server.name || "server"}`}
                    disabled={busy}
                    onClick={() => onChange(value.filter((item) => item.key !== server.key))}
                    className="flex size-8 shrink-0 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
                  >
                    <Trash2 id={`mcp-settings-server-${server.key}-remove-icon`} size={14} />
                  </button>
                </div>
                {server.transport === "stdio" ? (
                  <div id={`mcp-settings-server-${server.key}-stdio`} className="flex flex-col gap-2">
                    <div id={`mcp-settings-server-${server.key}-command-field`}>
                      <label id={`mcp-settings-server-${server.key}-command-label`} htmlFor={`mcp-settings-server-${server.key}-command`} className={labelClass}>
                        Command
                      </label>
                      <input
                        id={`mcp-settings-server-${server.key}-command`}
                        value={server.command}
                        disabled={busy}
                        spellCheck={false}
                        placeholder='npx -y @modelcontextprotocol/server-github'
                        onChange={(event) => update(server.key, { command: event.target.value })}
                        className={cn(inputClass, "font-mono text-xs")}
                      />
                    </div>
                    <div id={`mcp-settings-server-${server.key}-env-field`}>
                      <label id={`mcp-settings-server-${server.key}-env-label`} htmlFor={`mcp-settings-server-${server.key}-env`} className={labelClass}>
                        Environment
                      </label>
                      <textarea
                        id={`mcp-settings-server-${server.key}-env`}
                        value={server.envText}
                        disabled={busy}
                        spellCheck={false}
                        rows={3}
                        placeholder={"GITHUB_TOKEN=ghp_...\n# one NAME=value per line"}
                        onChange={(event) => update(server.key, { envText: event.target.value })}
                        className={areaClass}
                      />
                    </div>
                  </div>
                ) : (
                  <div id={`mcp-settings-server-${server.key}-remote`} className="flex flex-col gap-2">
                    <div id={`mcp-settings-server-${server.key}-url-field`}>
                      <label id={`mcp-settings-server-${server.key}-url-label`} htmlFor={`mcp-settings-server-${server.key}-url`} className={labelClass}>
                        URL
                      </label>
                      <input
                        id={`mcp-settings-server-${server.key}-url`}
                        value={server.url}
                        disabled={busy}
                        spellCheck={false}
                        placeholder="https://example.com/mcp"
                        onChange={(event) => update(server.key, { url: event.target.value })}
                        className={cn(inputClass, "font-mono text-xs")}
                      />
                    </div>
                    <div id={`mcp-settings-server-${server.key}-headers-field`}>
                      <label id={`mcp-settings-server-${server.key}-headers-label`} htmlFor={`mcp-settings-server-${server.key}-headers`} className={labelClass}>
                        Headers
                      </label>
                      <textarea
                        id={`mcp-settings-server-${server.key}-headers`}
                        value={server.headersText}
                        disabled={busy}
                        spellCheck={false}
                        rows={3}
                        placeholder={"Authorization: Bearer ...\n# one Name: value per line"}
                        onChange={(event) => update(server.key, { headersText: event.target.value })}
                        className={areaClass}
                      />
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <McpDiscover busy={busy} current={value} onAdd={addDiscovered} onListedStatus={setListedStatus} />

      <McpImport busy={busy} onImport={importJson} />
      {plugins.some(item=>item.config.mcp) && (
        <section id="mcp-plugin-servers" className="space-y-2 rounded border border-zinc-800 p-3 text-xs">
          <h3 id="mcp-plugin-title">Managed by Plugins</h3>
          {plugins.filter(item=>item.config.mcp).map(({current},index)=>(
            <p id={"mcp-plugin-"+index} key={current.info.id}>{current.info.id} · subject to agent and project overrides</p>
          ))}
          <button id="mcp-plugin-manage" type="button" className="text-sky-400" onClick={()=>send({ kind: "plugins" })}>Show Plugins</button>
        </section>
      )}

      {error ? (
        <p id="mcp-settings-error" className="text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
});

function codexScope(server: DiscoveredMcpServer) {
  if (server.source === "Codex") return "Global";
  if (server.source.startsWith("Project · ") && /[\\/]\.codex[\\/]config\.toml$/i.test(server.sourcePath)) {
    return server.source;
  }
  return null;
}

function McpDiscover({
  busy,
  current,
  onAdd,
  onListedStatus,
}: {
  busy: boolean;
  current: McpServerDraft[];
  onAdd: (servers: readonly DiscoveredMcpServer[]) => string | null;
  onListedStatus: (status: Record<string, { availability: McpAvailability; detail: string }>) => void;
}) {
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState(false);
  const [found, setFound] = useState<DiscoveredMcpServer[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [scannedCount, setScannedCount] = useState(0);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const currentNames = useMemo(() => new Set(current.map((server) => server.name.trim().toLowerCase()).filter(Boolean)), [current]);

  const scan = async () => {
    setScanning(true);
    setError(null);
    try {
      const result = await discoverMcpServers();
      setFound(result.servers);
      setNotes(result.notes);
      setScannedCount(result.scanned.length);
      setScanned(true);
      const nextSelected: Record<string, boolean> = {};
      for (const server of result.servers) {
        nextSelected[discoveredKey(server)] = !codexScope(server) && !currentNames.has(server.name.trim().toLowerCase());
      }
      setSelected(nextSelected);
      onListedStatus(await detectListed(current));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    void scan();
    // Scan once when the MCP settings panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const inherited = found.filter(codexScope);
  const visible = found.filter((server) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return `${server.name} ${server.source} ${server.command} ${server.url} ${server.sourcePath}`.toLowerCase().includes(needle);
  });
  const chosen = found.filter((server) => selected[discoveredKey(server)]);

  const addChosen = (servers: readonly DiscoveredMcpServer[]) => {
    const message = onAdd(servers);
    if (message) setError(message);
    else setError(null);
  };

  return (
    <>
    {scanned && (
      <section id="mcp-settings-inherited" className="space-y-2 px-3 py-2">
        <h3 className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">Inherited from Codex</h3>
        <p className="text-xs text-zinc-400">
          Codex can start global servers in any project. Project entries apply only in their own project.
          Turning off a ce-ade entry leaves the Codex configuration unchanged.
        </p>
        {inherited.length ? (
          <ul className="divide-y divide-zinc-800">
            {inherited.map((server) => (
              <li key={discoveredKey(server)} className="py-2">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-zinc-400">
                  <span className="text-sm font-medium break-all text-zinc-100">{server.name}</span>
                  <span className="break-all">{codexScope(server)}</span>
                  {!server.enabled && <span>Disabled in Codex</span>}
                  {currentNames.has(server.name.trim().toLowerCase()) && <span>Same name in ce-ade</span>}
                </div>
                <p className="mt-1 font-mono text-[11px] break-all text-zinc-400">{server.sourcePath}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-xs text-zinc-400">No Codex entries found in the scanned files.</p>}
      </section>
    )}
    <section id="mcp-settings-discover" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
      <div id="mcp-settings-discover-header" className="flex items-center justify-between gap-2">
        <h3 id="mcp-settings-discover-heading" className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
          Find servers
        </h3>
        <Button id="mcp-settings-discover-scan" size="xs" type="button" disabled={busy || scanning} onClick={() => void scan()}>
          <RefreshCw id="mcp-settings-discover-scan-icon" size={12} className={scanning ? "animate-spin" : undefined} />
          {scanning ? "Scanning" : "Scan"}
        </Button>
      </div>
      <p id="mcp-settings-discover-hint" className="mt-1 text-xs text-zinc-500">
        Looks through Cursor, Claude, VS Code, Codex, Gemini, Windsurf, Zed, Continue, Cline, Copilot, and saved projects. Adding a server copies it into the list above.
      </p>
      <div id="mcp-settings-discover-filter" className="relative mt-2">
        <Search id="mcp-settings-discover-filter-icon" size={12} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-zinc-500" />
        <input
          id="mcp-settings-discover-query"
          value={query}
          disabled={busy || scanning}
          spellCheck={false}
          placeholder="Filter found servers"
          onChange={(event) => setQuery(event.target.value)}
          className={cn(inputClass, "pl-8")}
        />
      </div>
      {scanned && found.length === 0 ? (
        <p id="mcp-settings-discover-empty" className="mt-3 text-xs text-zinc-600">
          No MCP servers found{scannedCount ? ` in ${scannedCount} config file${scannedCount === 1 ? "" : "s"}` : ""}.
        </p>
      ) : null}
      {visible.length > 0 ? (
        <ul id="mcp-settings-discover-list" className="mt-3 flex max-h-72 flex-col gap-1.5 overflow-y-auto">
          {visible.map((server) => {
            const key = discoveredKey(server);
            const already = currentNames.has(server.name.trim().toLowerCase());
            const rowId = `mcp-settings-discover-${domSafe(key)}`;
            return (
              <li id={rowId} key={key} className="flex items-start gap-2 rounded-md border border-zinc-800 px-2 py-1.5">
                <SettingsSwitch
                  id={`${rowId}-pick`}
                  checked={Boolean(selected[key])}
                  disabled={busy || scanning}
                  onChange={(event) => setSelected((currentSelected) => ({ ...currentSelected, [key]: event.target.checked }))}
                  className="mt-1"
                  aria-label={`Select ${server.name}`}
                />
                <div id={`${rowId}-body`} className="min-w-0 flex-1">
                  <div id={`${rowId}-title`} className="flex items-center gap-2">
                    <span id={`${rowId}-name`} className="truncate text-sm text-zinc-100">
                      {server.name}
                    </span>
                    <span id={`${rowId}-source`} className="truncate text-[11px] text-zinc-500">
                      {server.source}
                    </span>
                    {already ? (
                      <span id={`${rowId}-added`} className="text-[11px] text-zinc-500">
                        In list
                      </span>
                    ) : null}
                    <span id={`${rowId}-status`} title={server.detail} className={cn("ml-auto shrink-0 text-[11px]", availabilityClass(server.availability))}>
                      {availabilityLabel(server.availability)}
                    </span>
                  </div>
                  <p id={`${rowId}-detail`} className="truncate font-mono text-[11px] text-zinc-500" title={server.sourcePath}>
                    {server.transport === "stdio" ? joinCommand([server.command, ...server.args]) : server.url}
                  </p>
                </div>
                <Button id={`${rowId}-add`} size="xs" type="button" disabled={busy || scanning} onClick={() => addChosen([server])}>
                  {already ? "Replace" : "Add"}
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {found.length > 0 ? (
        <div id="mcp-settings-discover-actions" className="mt-2 flex items-center gap-2">
          <Button id="mcp-settings-discover-add" size="xs" type="button" disabled={busy || scanning || chosen.length === 0} onClick={() => addChosen(chosen)}>
            Add selected
          </Button>
          <span id="mcp-settings-discover-count" className="text-[11px] text-zinc-500">
            {found.length} found
          </span>
        </div>
      ) : null}
      {notes.length > 0 ? (
        <ul id="mcp-settings-discover-notes" className="mt-2 flex flex-col gap-1">
          {notes.map((note, index) => (
            <li id={`mcp-settings-discover-note-${index}`} key={`${index}-${note}`} className="text-[11px] text-amber-300">
              {note}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p id="mcp-settings-discover-error" className="mt-2 text-xs text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </section>
    </>
  );
}

function discoveredKey(server: DiscoveredMcpServer) {
  return `${server.sourcePath}\u0000${server.name}\u0000${server.command}\u0000${server.url}`;
}

function draftFromDiscovered(server: DiscoveredMcpServer): McpServerDraft {
  return {
    key: crypto.randomUUID(),
    name: server.name,
    enabled: server.enabled,
    transport: server.transport,
    command: server.command ? joinCommand([server.command, ...server.args]) : "",
    envText: server.env.map((pair) => `${pair.name}=${pair.value}`).join("\n"),
    url: server.url,
    headersText: server.headers.map((pair) => `${pair.name}: ${pair.value}`).join("\n"),
  };
}

async function detectListed(servers: readonly McpServerDraft[]) {
  const status: Record<string, { availability: McpAvailability; detail: string }> = {};
  const programs = servers.filter((server) => server.transport === "stdio").map((server) => splitCommand(server.command)[0] ?? "").filter(Boolean);
  const detected = programs.length > 0 ? await lspDetect(programs) : [];
  const byProgram = Object.fromEntries(detected.map((item) => [item.program, item]));
  for (const server of servers) {
    if (server.transport !== "stdio") continue;
    const program = splitCommand(server.command)[0] ?? "";
    const hit = program ? byProgram[program] : undefined;
    if (!program) continue;
    status[server.key] = hit?.found
      ? { availability: "found", detail: hit.path ?? program }
      : { availability: "missing", detail: "Command not found" };
  }
  return status;
}

function availabilityLabel(availability: McpAvailability) {
  if (availability === "found") return "Found";
  if (availability === "missing") return "Missing";
  if (availability === "offline") return "Offline";
  return "Remote";
}

function availabilityClass(availability: McpAvailability) {
  if (availability === "found") return "text-emerald-400";
  if (availability === "missing" || availability === "offline") return "text-amber-300";
  return "text-zinc-500";
}

function domSafe(value: string) {
  return value.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 80);
}

function McpImport({ busy, onImport }: { busy: boolean; onImport: (text: string) => string | null }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <section id="mcp-settings-import" className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
      <h3 id="mcp-settings-import-heading" className="text-[11px] font-semibold tracking-wide text-zinc-500 uppercase">
        Import
      </h3>
      <p id="mcp-settings-import-hint" className="mt-1 text-xs text-zinc-500">
        Paste a Cursor, Claude, or standard MCP JSON config. Matching names replace servers already in the list.
      </p>
      <textarea
        id="mcp-settings-import-json"
        value={text}
        disabled={busy}
        spellCheck={false}
        rows={5}
        placeholder={'{\n  "mcpServers": {\n    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] }\n  }\n}'}
        onChange={(event) => {
          setText(event.target.value);
          setError(null);
        }}
        className={cn(areaClass, "mt-2")}
      />
      <div id="mcp-settings-import-actions" className="mt-2 flex items-center gap-2">
        <Button
          id="mcp-settings-import-apply"
          size="xs"
          type="button"
          disabled={busy || text.trim() === ""}
          onClick={() => {
            const message = onImport(text);
            if (message) setError(message);
            else {
              setText("");
              setError(null);
            }
          }}
        >
          Add servers
        </Button>
      </div>
      {error ? (
        <p id="mcp-settings-import-error" className="mt-2 text-xs text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function mergeServers(current: readonly McpServerDraft[], imported: readonly McpServerDraft[]) {
  const next = [...current];
  for (const server of imported) {
    const index = next.findIndex((item) => item.name.trim().toLowerCase() === server.name.trim().toLowerCase());
    if (index >= 0) next[index] = { ...server, key: next[index].key };
    else next.push(server);
  }
  return next;
}

function serversFromImport(text: string): { servers: McpServerDraft[] } | { error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (caught) {
    return { error: `That is not valid JSON: ${caught instanceof Error ? caught.message : String(caught)}` };
  }
  const entries = configEntries(parsed);
  if ("error" in entries) return entries;
  if (entries.entries.length === 0) return { error: "No MCP servers found. Use a mcpServers object or array." };
  const servers: McpServerDraft[] = [];
  for (const entry of entries.entries) {
    const draft = draftFromConfig(entry.name, entry.config);
    if ("error" in draft) return draft;
    servers.push(draft.server);
  }
  return { servers };
}

function configEntries(parsed: unknown): { entries: { name: string; config: Record<string, unknown> }[] } | { error: string } {
  if (Array.isArray(parsed)) return entriesFromList(parsed);
  if (!parsed || typeof parsed !== "object") return { error: "The JSON must be an object or a list of servers." };
  const record = parsed as Record<string, unknown>;
  const nested = record.mcpServers ?? record.servers;
  if (Array.isArray(nested)) return entriesFromList(nested);
  if (nested && typeof nested === "object") return entriesFromMap(nested as Record<string, unknown>);
  if ("command" in record || "url" in record) return { entries: [{ name: typeof record.name === "string" ? record.name : "server", config: record }] };
  return entriesFromMap(record);
}

function entriesFromList(items: unknown[]): { entries: { name: string; config: Record<string, unknown> }[] } | { error: string } {
  const entries: { name: string; config: Record<string, unknown> }[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { error: "Each server in the list must be an object." };
    const config = item as Record<string, unknown>;
    const name = typeof config.name === "string" ? config.name : "";
    entries.push({ name, config });
  }
  return { entries };
}

function entriesFromMap(map: Record<string, unknown>): { entries: { name: string; config: Record<string, unknown> }[] } | { error: string } {
  const entries: { name: string; config: Record<string, unknown> }[] = [];
  for (const [name, value] of Object.entries(map)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return { error: `"${name}" is not an MCP server object.` };
    entries.push({ name, config: value as Record<string, unknown> });
  }
  return { entries };
}

function draftFromConfig(name: string, config: Record<string, unknown>): { server: McpServerDraft } | { error: string } {
  const trimmed = (typeof config.name === "string" ? config.name : name).trim();
  if (!NAME_PATTERN.test(trimmed)) return { error: trimmed ? `"${trimmed}" is not a valid MCP server name.` : "A server in that JSON has no name." };
  const url = typeof config.url === "string" ? config.url.trim() : "";
  const command = typeof config.command === "string" ? config.command : "";
  const args = stringList(config.args);
  if ("error" in args) return { error: `${trimmed}: ${args.error}` };
  const transport = transportOf(config, url, command);
  const env = pairText(config.env, "=");
  if ("error" in env) return { error: `${trimmed}: ${env.error}` };
  const headers = pairText(config.headers, ": ");
  if ("error" in headers) return { error: `${trimmed}: ${headers.error}` };
  const disabled = config.disabled === true || config.enabled === false;
  return {
    server: {
      key: crypto.randomUUID(),
      name: trimmed,
      enabled: !disabled,
      transport,
      command: command ? joinCommand([command, ...args.values]) : "",
      envText: env.text,
      url,
      headersText: headers.text,
    },
  };
}

function transportOf(config: Record<string, unknown>, url: string, command: string): McpTransport {
  const raw = typeof config.type === "string" ? config.type : typeof config.transport === "string" ? config.transport : "";
  const kind = raw.trim().toLowerCase();
  if (kind === "http" || kind === "sse" || kind === "stdio") return kind;
  if (url && !command) return "http";
  return "stdio";
}

function stringList(value: unknown): { values: string[] } | { error: string } {
  if (value == null) return { values: [] };
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) return { error: "args must be a list of strings." };
  return { values: value };
}

function pairText(value: unknown, separator: string): { text: string } | { error: string } {
  if (value == null) return { text: "" };
  const pairs: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return { error: "env and headers entries must be objects." };
      const record = item as Record<string, unknown>;
      if (typeof record.name !== "string" || typeof record.value !== "string") return { error: "env and headers entries need string name and value fields." };
      pairs.push(`${record.name}${separator}${record.value}`);
    }
    return { text: pairs.join("\n") };
  }
  if (typeof value === "object") {
    for (const [name, item] of Object.entries(value as Record<string, unknown>)) {
      if (typeof item !== "string") return { error: `The value for ${name} must be a string.` };
      pairs.push(`${name}${separator}${item}`);
    }
    return { text: pairs.join("\n") };
  }
  return { error: "env and headers must be an object or a list." };
}
