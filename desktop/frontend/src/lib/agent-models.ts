import type { AdvertisedModel, AgentModelQuote, AgentPreset, AiChatModel, AiChatPreset, AgentSettings, SessionModelCatalog, ThinkingMode } from "../../../types/git";
import type { ChatRuntime } from "../../../types/agents";

export type InputModel = Pick<AiChatModel, "id" | "inputModalities">;

export function modelInputs(model: InputModel) {
  if (model.inputModalities?.length) return model.inputModalities;
  // Custom IDs and offline drafts can precede discovery.
  if (/^(?:amazon\/)?ergo-1\.0$/i.test(model.id.trim())) return ["text"];
}

/** Unknown capabilities keep the existing attachment behavior. */
export function rejectsImages(id: string, models: readonly InputModel[]) {
  const inputs = modelInputs(models.find(model => model.id === id) ?? { id });
  return inputs != null && !inputs.includes("image");
}

export const THINKING_LEVELS: { id: ThinkingMode; label: string }[] = [
  { id: "none", label: "None" },
  { id: "minimal", label: "Minimal" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "X-High" },
  { id: "max", label: "Max" },
];

const THINKING_IDS = new Set<string>(THINKING_LEVELS.map((level) => level.id));

export function isThinkingLevel(value: string): value is ThinkingMode {
  return THINKING_IDS.has(value);
}

/** Map a provider effort name onto ce-ade's thinking ids. */
export function normalizeThinkingEffort(value: string): ThinkingMode | null {
  const key = value.trim().toLowerCase().replace(/[_ ]+/g, "-");
  if (key === "off" || key === "none") return "none";
  if (key === "xhigh" || key === "x-high" || key === "extra-high") return "xhigh";
  return isThinkingLevel(key) ? key : null;
}

export type Intelligence = "low" | "medium" | "high";
export type ModelFilters = { files: boolean; images: boolean; intelligence: Intelligence | null };

export function attachmentSupport(model: AiChatModel) {
  const inputs = modelInputs(model)?.filter(input => input !== "text") ?? [];
  if (model.fileInput || inputs.some(input => ["pdf", "document", "file"].includes(input)) || new Set(inputs).size > 1) return "files";
  if (inputs.includes("image")) return "images";
}

/** Estimate from the highest advertised capability, independent of the user's thinking setting. */
export function modelIntelligence(model: AiChatModel): Intelligence | undefined {
  const efforts = knownEfforts(model.reasoningEfforts);
  if (efforts?.some(level => level === "high" || level === "xhigh" || level === "max")) return "high";
  if (model.reasoning || efforts?.some(level => level !== "none")) return "medium";
  if (model.reasoning === false || efforts?.includes("none")) return "low";
}

export function filterPickerModels(models: readonly AgentModelQuote[], needle: string, filters: ModelFilters) {
  return models.filter(model => {
    if (needle && !model.id.toLowerCase().includes(needle) && !model.name.toLowerCase().includes(needle)) return false;
    if (filters.intelligence && modelIntelligence(model) !== filters.intelligence) return false;
    if (!filters.files && !filters.images) return true;
    const support = attachmentSupport(model);
    return support != null && filters[support];
  });
}

function knownEfforts(values: readonly string[] | undefined): ThinkingMode[] | undefined {
  if (!values) return undefined;
  const next: ThinkingMode[] = [];
  for (const value of values) {
    const level = normalizeThinkingEffort(value);
    if (level && !next.includes(level)) next.push(level);
  }
  return values.length > 0 && next.length === 0 ? undefined : next;
}

function mergeEfforts(rows: readonly AdvertisedModel[]): ThinkingMode[] | undefined {
  if (!rows.length || rows.some((row) => row.efforts == null || (row.efforts.length > 0 && !knownEfforts(row.efforts)?.length))) {
    return undefined;
  }
  const next: ThinkingMode[] = [];
  for (const row of rows) {
    for (const level of knownEfforts(row.efforts) ?? []) {
      if (!next.includes(level)) next.push(level);
    }
  }
  return next;
}

/**
 * Thinking levels the current provider and model offer.
 * `null` means the catalog has not said, so every level stays available.
 */
export function offeredThinking(rows: readonly SessionModelCatalog[] | null, agent: string, model: string): ThinkingMode[] | null {
  const advertised = rows && advertisedModelsFor(rows, agent);
  if (!advertised) return null;
  const id = model.trim();
  if (!id) {
    const union = mergeEfforts(advertised);
    return union ?? null;
  }
  const match = advertised.find((row) => row.id === id) ?? advertised.find((row) => antigravityBaseModel(row.id) === id);
  if (!match) return null;
  return knownEfforts(match.efforts) ?? null;
}

export function thinkingAllowed(offered: readonly ThinkingMode[] | null, level: ThinkingMode | null) {
  return level == null || offered == null || offered.includes(level);
}

export function clampThinking(level: ThinkingMode | null, offered: readonly ThinkingMode[] | null): ThinkingMode | null {
  return thinkingAllowed(offered, level) ? level : null;
}

/** The model's saved level, then the agent's. `null` leaves thinking to the agent. */
export function defaultThinking(settings: Pick<AgentSettings, "thinking" | "modelThinking">, agent: string, model: string): ThinkingMode | null {
  const id = model.trim();
  const forModel = id ? settings.modelThinking?.[agent]?.[id] : undefined;
  if (forModel && isThinkingLevel(forModel)) return forModel;
  const forAgent = settings.thinking?.[agent];
  return forAgent && isThinkingLevel(forAgent) ? forAgent : null;
}

/** Built-in agents. Used when the runtime list has not arrived yet. */
export const BUILTIN_AGENTS = ["codex", "claude", "copilot", "opencode", "pi", "antigravity", "grok-build"];

/** Agents that run in ce-ade's own agent service. Must match `AGENTS` in src-tauri/src/agents/host.rs. */
export const DAEMON_AGENTS: readonly string[] = ["codex", "claude", "copilot", "opencode", "antigravity", "grok-build", "pi"];

export const RUNTIME_LABELS: Record<ChatRuntime, string> = { daemon: "ce-ade" };

/** What runs a chat. Every chat uses ce-ade's agent service. */
export function chatRuntimeOf(_recordId: string | null | undefined, _agent: string): ChatRuntime {
  return "daemon";
}

/** The agents among `known` that the ce-ade runtime can run. */
export function runtimeAgents(known: readonly string[]) {
  return [...known];
}

const BUILTIN_AGENT_LABELS: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  copilot: "GitHub Copilot",
  opencode: "OpenCode",
  pi: "Pi",
  antigravity: "Antigravity",
  "grok-build": "Grok Build",
};

/** Display name for a built-in agent. Custom labels stay with the caller. */
export function builtinAgentLabel(name: string) {
  const key = name.trim().toLowerCase();
  return BUILTIN_AGENT_LABELS[key] ?? name;
}

/** Known agents in the saved menu order. Names missing from the order stay at the end, in their original order. */
export function orderAgents(known: readonly string[], order: readonly string[] | null | undefined) {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const name of known) {
    const key = name.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(name);
  }
  if (!order?.length) return unique;
  const rank = new Map<string, number>();
  for (const [index, name] of order.entries()) {
    const key = name.trim().toLowerCase();
    if (key && !rank.has(key)) rank.set(key, index);
  }
  return unique
    .map((name, index) => ({ name, index, rank: rank.get(name.toLowerCase()) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.name);
}

/** `order` with the agents in `shown` rearranged. The others keep their places. */
export function reorderShown(order: readonly string[], shown: readonly string[]) {
  const next = [...shown];
  return order.map((name) => (shown.includes(name) ? next.shift()! : name));
}

/** A missing list means every agent, matching a settings file that has no enabled list. */
export function agentEnabled(name: string, enabledAgents: readonly string[] | null | undefined) {
  if (enabledAgents == null) return true;
  const key = name.trim().toLowerCase();
  return key.length > 0 && enabledAgents.some((item) => item.trim().toLowerCase() === key);
}

/** Agents the editor menu offers. A missing list means every known agent, in `order` when one is saved. */
export function selectableAgents(known: readonly string[], enabledAgents: readonly string[] | null | undefined, order?: readonly string[] | null, ignore = "") {
  return orderAgents(known, order).filter(name => agentEnabled(name, enabledAgents) && !modelIgnore(ignore, name)(""));
}

const ANTIGRAVITY_EFFORT = /^(.*)-(xhigh|high|medium|low|minimal)$/;

/** Current Antigravity IDs omit the thinking suffix that older CLIs baked into the model. */
export function antigravityBaseModel(id: string) {
  const match = ANTIGRAVITY_EFFORT.exec(id.trim());
  return match ? match[1] : id.trim();
}

/** Thinking level that an older Antigravity model ID carried in its suffix. */
export function antigravityEffort(id: string): ThinkingMode | null {
  const match = ANTIGRAVITY_EFFORT.exec(id.trim());
  return match && isThinkingLevel(match[2]) ? match[2] : null;
}

function collapseAntigravityModels(models: AdvertisedModel[]) {
  const current = models.some((model) => !ANTIGRAVITY_EFFORT.test(model.id));
  if (!current) return models;
  const seen = new Set<string>();
  const next: AdvertisedModel[] = [];
  for (const model of models) {
    const id = antigravityBaseModel(model.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const named = models.find((row) => row.id === id);
    const variants = models.filter((row) => antigravityBaseModel(row.id) === id);
    const efforts = mergeEfforts(variants);
    const base = named ?? { id, name: model.name.replace(/\s*\((?:Minimal|Low|Medium|High|XHigh|Extra(?: high)?)\)$/i, "").trim() || id };
    next.push(efforts ? { ...base, efforts } : base);
  }
  return next;
}

/** Map a saved Antigravity ID onto the list Settings and chat currently show. */
export function canonicalAgentModel(agent: string, id: string, known: readonly { id: string }[] | null | undefined) {
  const value = id.trim();
  if (!value || agent.trim().toLowerCase() !== "antigravity") return value;
  const base = antigravityBaseModel(value);
  if (base === value) return value;
  if (!known?.length || known.some((row) => row.id === base) || known.some((row) => !ANTIGRAVITY_EFFORT.test(row.id))) return base;
  return value;
}

/** Both Settings and chat pickers use the provider-wide catalog. */
export function advertisedModelsFor(rows: readonly SessionModelCatalog[], agent: string): AdvertisedModel[] | null {
  const mine = rows.filter((row) => row.agent.toLowerCase() === agent.trim().toLowerCase());
  if (agent.trim().toLowerCase() === "codex") {
    const probe = mine.find((row) => row.session === "ce-ade-models" && !row.cwd);
    return probe?.models.map((model) => ({ ...model, efforts: knownEfforts(model.efforts) })) ?? null;
  }
  if (mine.length === 0) return null;
  const models: AdvertisedModel[] = [];
  const index = new Map<string, number>();
  for (const row of mine) {
    for (const model of row.models) {
      const id = model.id.trim();
      if (!id) continue;
      const efforts = knownEfforts(model.efforts);
      const existing = index.get(id);
      if (existing != null) {
        // Session snapshots can list a model before the probe reports its thinking levels.
        if (model.inputModalities?.length && (!models[existing].inputModalities || row.session === "ce-ade-models")) {
          models[existing] = { ...models[existing], inputModalities: model.inputModalities };
        }
        if (models[existing].efforts == null && efforts) models[existing] = { ...models[existing], efforts };
        continue;
      }
      index.set(id, models.length);
      models.push({ ...model, id, name: model.name.trim() || id, efforts });
    }
  }
  return agent.trim().toLowerCase() === "antigravity" ? collapseAntigravityModels(models) : models;
}

type Catalog = Record<string, readonly AgentModelQuote[]>;

function claudeName(name: string) {
  return name.trim().toLowerCase().replace(/^.*\//, "").replace(/^claude[ -]+/, "").replace(/\s*\(latest\)$/, "").replace(/[ ._-]+/g, "-");
}

export function claudeMetadata(model: AdvertisedModel, catalog: Catalog, agent = "") {
  const [provider, id] = model.id.includes("/") ? model.id.toLowerCase().split("/", 2) : [agent, model.id.toLowerCase()];
  const copilot = provider === "github-copilot" || provider === "copilot";
  const claude = provider === "claude-agent" || provider === "claude" || provider === "anthropic";
  if (!claude && !id.startsWith("claude-")) return;
  const alias = claudeName(id);
  const family = alias.split("-")[0];
  const named = claudeName(model.name);
  const key = /\d/.test(alias) ? alias : named.startsWith(family + "-") && /\d/.test(named) ? named : alias;
  const upstream = catalog.claude ?? [];
  const pools = copilot ? [catalog.copilot ?? [], upstream] : [upstream];
  const find = (rows: readonly AgentModelQuote[]) =>
    rows.find(row => row.id === id) ??
    rows.find(row => row.id === "claude-" + key) ??
    rows.find(row => claudeName(row.name) === key || claudeName(row.id) === key);
  const quote = pools.map(find).find(Boolean);
  if (quote) {
    const fallback = copilot ? find(upstream) : undefined;
    return {
      ...quote,
      releaseDate: quote.releaseDate ?? fallback?.releaseDate,
      lastUpdated: quote.lastUpdated ?? fallback?.lastUpdated,
    };
  }
  // A bare family alias follows the newest standard release. Never substitute a different explicit version.
  if (!claude || !["opus", "sonnet", "haiku", "fable"].includes(key)) return;
  const latest = upstream.filter(row => {
    const name = claudeName(row.name);
    return name.startsWith(key + "-") && /^\d+(-\d+)?$/.test(name.slice(key.length + 1));
  }).sort((a, b) => (b.releaseDate ?? "").localeCompare(a.releaseDate ?? "") ||
    b.name.localeCompare(a.name, undefined, { numeric: true }))[0];
  if (latest) return { ...latest, estimatedFrom: latest.name };
}

function modelKey(value: string) {
  return value.toLowerCase().replace(/^.*\//, "").replace(/^(google|openai) +/, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/-$/, "");
}

const referenceProviders = new Map([
  ["muse", "muse"], ["flint", "flint"], ["hy4", "tencent"], ["big", "opencode"],
  ["grok", "xai"], ["composer", "cursor"], ["kimi", "moonshotai"], ["glm", "zai"],
  ["deepseek", "deepseek"], ["mimo", "xiaomi"], ["nemotron", "nvidia"],
]);

function referenceKey(value: string) {
  return modelKey(value)
    .replace(/^cursor-composer-/, "composer-")
    .replace(/^(composer|muse-ember|muse-wonder|flint)-v(?=\d)/, "$1-")
    .replace(/^(muse-wonder|muse-ember)-(\d+)-0$/, "$1-$2")
    .replace(/^nvidia-nemotron-/, "nemotron-")
    .replace(/^glm-(\d+)p(\d+)/, "glm-$1-$2")
    .replace(/^deepseek-v(\d)(\d)(?=-|$)/, "deepseek-v$1-$2");
}

function referenceMetadata(model: AdvertisedModel, catalog: Catalog, agent: string): AgentModelQuote | undefined {
  const key = referenceKey(model.id);
  const upstream = referenceProviders.get(key.split("-")[0]);
  if (!upstream) return;
  const provider = model.id.includes("/") ? model.id.split("/")[0].toLowerCase() : agent;
  const free = provider === "opencode" && key.endsWith("-free");
  const base = free ? key.slice(0, -5) : key.replace(/^(deepseek-v.+)-(?:\d{4}|\d{8})$/, "$1");
  const pools = new Set([catalog[provider], catalog["@" + provider], catalog["@" + upstream],
    catalog["@opencode"], catalog.opencode, catalog["@vercel"], catalog["@openrouter"]]);
  if (["cursor", "muse", "flint", "tencent", "opencode"].includes(upstream)) {
    for (const [source, rows] of Object.entries(catalog)) {
      if (source.startsWith("@")) pools.add(rows);
    }
  }
  const find = (target: string) => {
    let best: AgentModelQuote | undefined;
    for (const rows of pools) {
      if (!rows) continue;
      const row = rows.find(item => referenceKey(item.id) === target) ??
        rows.find(item => referenceKey(item.name) === target && !referenceKey(item.id).endsWith("-free"));
      if (!row) continue;
      best = best ? {
        ...best,
        inputPerMillion: Number.isFinite(best.inputPerMillion) ? best.inputPerMillion : row.inputPerMillion,
        outputPerMillion: Number.isFinite(best.outputPerMillion) ? best.outputPerMillion : row.outputPerMillion,
        releaseDate: best.releaseDate ?? row.releaseDate,
        lastUpdated: best.lastUpdated ?? row.lastUpdated,
      } : row;
      if (best.releaseDate && best.lastUpdated && Number.isFinite(best.inputPerMillion) && Number.isFinite(best.outputPerMillion)) break;
    }
    return best;
  };
  const exact = find(key);
  if (key === base) return exact;
  const fallback = find(base);
  if (!free && !exact) return fallback && { ...fallback, estimatedFrom: fallback.name };
  return {
    id: model.id, name: model.name,
    inputPerMillion: exact?.inputPerMillion ?? 0,
    outputPerMillion: exact?.outputPerMillion ?? 0,
    releaseDate: exact?.releaseDate ?? fallback?.releaseDate,
    lastUpdated: exact?.lastUpdated ?? fallback?.lastUpdated,
    estimatedFrom: fallback && (!exact?.releaseDate || !exact.lastUpdated) ? fallback.name : undefined,
  };
}

function catalogMetadata(model: AdvertisedModel, catalog: Catalog, agent = ""): AgentModelQuote | undefined {
  const id = modelKey(model.id);
  const gemini = id.startsWith("gemini-");
  if (!gemini && !id.startsWith("gpt-")) {
    return referenceMetadata(model, catalog, agent) ?? claudeMetadata(model, catalog, agent);
  }

  const provider = model.id.includes("/") ? model.id.split("/")[0].toLowerCase() : agent;
  const upstream = (gemini ? catalog.gemini : catalog.codex) ?? [];
  const find = (rows: readonly AgentModelQuote[], key: string) =>
    rows.find(row => row.id === key) ??
    rows.find(row => modelKey(row.id) === key || modelKey(row.name) === key);
  const direct = find(upstream, id) ?? (gemini ? find(catalog["@google"] ?? [], id) : undefined);
  const copilot = provider === "github-copilot" || provider === "copilot"
    ? find(catalog.copilot ?? [], id) : undefined;
  if (copilot) return {
    ...copilot,
    releaseDate: copilot.releaseDate ?? direct?.releaseDate,
    lastUpdated: copilot.lastUpdated ?? direct?.lastUpdated,
  };
  if (direct) return direct;

  // Preserve runtime IDs. A routing tier or orchestrator can have its own rates.
  const estimate = (row?: AgentModelQuote) => row && { ...row, estimatedFrom: row.name };
  if (/^gemini-\d+-\d+-pro$/.test(id)) {
    const preview = [...upstream, ...(catalog["@google"] ?? [])].filter(row => {
      const slug = modelKey(row.id);
      return slug === id + "-preview" || slug === id + "-latest" ||
        (slug.startsWith(id + "-preview-") && /^[\d-]+$/.test(slug.slice(id.length + 9)));
    }).sort((a, b) => (b.releaseDate ?? "").localeCompare(a.releaseDate ?? ""));
    return estimate(preview[0]);
  }
  const base = id.replace(/-(fast|highspeed)$/, "");
  if (base !== id) {
    const quote = find(upstream, base + "-priority") ?? find(upstream, base);
    if (quote) return estimate(quote);
  }
  const orchestrator = /^gemini-pro-orchestrator(?:-([a-z0-9]+))?$/.exec(id);
  const named = modelKey(model.name);
  if (orchestrator && /^gemini-\d/.test(named)) {
    const quote = find(upstream, named);
    if (quote) return estimate(quote);
  }
  // Match a named generation across minor releases, without crossing a major version.
  const generation = /^(gemini|gpt)-(\d+)-([a-z]+)$/.exec(base);
  if (!orchestrator && !generation) return;
  const family = orchestrator?.[1] ?? generation?.[3] ?? "pro";
  const major = generation?.[2];
  const matches = (value: string) => {
    const key = modelKey(value);
    if (!key.startsWith(gemini ? "gemini-" : "gpt-")) return false;
    const tokens = key.split("-").slice(1);
    if (major && tokens[0] !== major) return false;
    if (!tokens.includes(family)) return false;
    // A named orchestrator may include "pro", but never borrow a different tier.
    return tokens.every(token => token === family || /^\d+$/.test(token) ||
      ["preview", "latest", "stable", "experimental", "exp", "high", "low"].includes(token) ||
      (gemini && token === "pro"));
  };
  const candidates = upstream.filter(row => matches(row.id) || matches(row.name));
  candidates.sort((a, b) => (b.releaseDate ?? "").localeCompare(a.releaseDate ?? "") ||
    a.id.length - b.id.length || a.id.localeCompare(b.id));
  return estimate(candidates[0]);
}

export function gatewayMetadata(model: AiChatModel, catalog: Catalog, dates?: Pick<AiChatModel, "releaseDate" | "lastUpdated">): AiChatModel {
  if (model.inputPerMillion != null && model.outputPerMillion != null && dates?.releaseDate && dates.lastUpdated) return { ...dates, ...model };
  const match = catalogMetadata(model, catalog);
  return {
    ...model,
    inputPerMillion: model.inputPerMillion ?? match?.inputPerMillion,
    outputPerMillion: model.outputPerMillion ?? match?.outputPerMillion,
    releaseDate: model.releaseDate ?? dates?.releaseDate ?? match?.releaseDate,
    lastUpdated: model.lastUpdated ?? dates?.lastUpdated ?? match?.lastUpdated,
    estimatedFrom: match?.estimatedFrom,
  };
}

export function quotesForAdvertised(catalog: readonly AgentModelQuote[], advertised: readonly AdvertisedModel[] | null, agent = "", catalogs: Catalog = {}): AgentModelQuote[] {
  advertised ??= catalog;
  const byId = new Map(catalog.map((model) => [model.id, model]));
  const sources = { ...catalogs, [agent]: catalog };
  return advertised.map((model) => {
    const exact = byId.get(model.id);
    // Only an exact catalog ID can fill in missing capabilities. Price estimates
    // may describe a different model or version.
    const inputModalities = model.inputModalities ?? exact?.inputModalities;
    const reasoningEfforts = model.efforts ?? exact?.reasoningEfforts;
    if (exact?.releaseDate && exact.lastUpdated && Number.isFinite(exact.inputPerMillion) && Number.isFinite(exact.outputPerMillion)) {
      return inputModalities === exact.inputModalities && reasoningEfforts === exact.reasoningEfforts
        ? exact : { ...exact, inputModalities, reasoningEfforts };
    }
    const match = catalogMetadata(model, sources, agent);
    if (exact) return {
      ...exact,
      inputModalities,
      reasoningEfforts,
      estimatedFrom: exact.estimatedFrom ?? match?.estimatedFrom,
      inputPerMillion: Number.isFinite(exact.inputPerMillion) ? exact.inputPerMillion : match?.inputPerMillion ?? Number.NaN,
      outputPerMillion: Number.isFinite(exact.outputPerMillion) ? exact.outputPerMillion : match?.outputPerMillion ?? Number.NaN,
      releaseDate: exact.releaseDate ?? match?.releaseDate,
      lastUpdated: exact.lastUpdated ?? match?.lastUpdated,
    };
    const sameModel = match?.id === model.id ? match : undefined;
    return {
      inputPerMillion: Number.NaN, outputPerMillion: Number.NaN,
      ...match, id: model.id, name: model.name || model.id,
      inputModalities: inputModalities ?? sameModel?.inputModalities,
      reasoningEfforts: reasoningEfforts ?? sameModel?.reasoningEfforts,
      reasoning: sameModel?.reasoning,
      fileInput: sameModel?.fileInput,
    };
  });
}

export type ModelSort = "default" | "price-asc" | "price-desc" | "updated-desc" | "updated-asc" | "release-desc" | "release-asc";

export function sortModels<T extends AiChatModel>(rows: T[], sort: ModelSort) {
  if (sort === "default") return rows;
  const direction = sort.endsWith("-asc") ? 1 : -1;
  const value = (row: T) => {
    if (sort.startsWith("price")) return row.outputPerMillion ?? Number.NaN;
    return Date.parse((sort.startsWith("updated") ? row.lastUpdated : row.releaseDate) ?? "");
  };
  return rows.sort((a, b) => {
    const left = value(a);
    const right = value(b);
    if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : 0;
    if (!Number.isFinite(right)) return -1;
    return direction * (left - right) || a.name.localeCompare(b.name);
  });
}

// Only * and ? are special. Retry the most recent star rather than backtracking through a user-supplied regex.
function globMatches(pattern: string, text: string) {
  let p = 0, i = 0, star = -1, retry = 0;
  while (i < text.length) {
    if (pattern[p] === "*") {
      star = p++;
      retry = i;
    } else if (pattern[p] === "?" || pattern[p] === text[i]) {
      p++;
      i++;
    } else if (star >= 0) {
      p = star + 1;
      i = ++retry;
    } else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

const ignoreNone = () => false;

/** Match provider, qualified or bare ID, and advertised names. Keep custom IDs covered before discovery. */
export function modelIgnore(text: string | undefined, provider: string, models: readonly Pick<AiChatModel, "id" | "name" | "provider">[] = []): (id: string) => boolean {
  if (!text?.trim()) return ignoreNone;
  const patterns = text.toLowerCase().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const matches = (value: string) => patterns.some(pattern => globMatches(pattern, value));
  const source = provider.trim().toLowerCase();
  if (matches(source) || matches(source + "/")) return () => true;
  const named = new Set<string>();
  for (const model of models) {
    const id = model.id.toLowerCase();
    const upstream = model.provider?.toLowerCase();
    if ((model.name && matches(model.name.trim().toLowerCase())) ||
        (upstream && (matches(upstream) || matches(upstream + "/" + id.split("/").at(-1))))) named.add(id);
  }
  return value => {
    const id = value.trim().toLowerCase();
    if (!id) return false;
    const slash = id.indexOf("/");
    return named.has(id) || matches(id) || matches(source + "/" + id) ||
      (slash >= 0 && (matches(id.slice(0, slash)) || matches(id.slice(id.lastIndexOf("/") + 1))));
  };
}

export function providerModels(agent: string, defaultModelId: string, catalog: readonly AgentModelQuote[], advertised: readonly SessionModelCatalog[] | null, catalogs: Catalog = {}, ignore = "") {
  const accessible = advertised && advertisedModelsFor(advertised, agent);
  const available = agent === "codex" && accessible == null ? [] : quotesForAdvertised(catalog, accessible, agent, catalogs);
  const ignored = modelIgnore(ignore, agent, ignore && accessible ? [...available, ...accessible] : available);
  const saved = canonicalAgentModel(agent, defaultModelId, accessible);
  const resolvedDefault = ignored(saved) ? "" : saved;
  const quotes = ignore ? available.filter(row => !ignored(row.id)) : available;
  const rows = agent !== "codex" && resolvedDefault && !quotes.some(model => model.id === resolvedDefault)
    ? [...quotes, ...quotesForAdvertised(catalog, [{ id: resolvedDefault, name: resolvedDefault }], agent, catalogs)]
    : quotes;
  return { rows, quotes, accessible, defaultModelId: resolvedDefault, ignored, discovering: !accessible && !available.length };
}

export function composerModels(provider: ReturnType<typeof providerModels>, hiddenIds: readonly string[] = []) {
  const known = provider.accessible ?? provider.rows;
  const currentId = (id: string) => {
    const value = id.trim();
    const base = antigravityBaseModel(value);
    return base !== value && !known.some((row) => row.id === value) && known.some((row) => row.id === base) ? base : value;
  };
  const hidden = new Set(hiddenIds);
  const catalog = provider.rows.filter(model => !hidden.has(model.id));
  // Keep saved choices during discovery. An authoritative provider response can retire them.
  const allowed = (id: string) => !hidden.has(id) && !provider.ignored(id) && (provider.discovering || catalog.some(model => model.id === id));
  const fallback = allowed(provider.defaultModelId) ? provider.defaultModelId : "";
  return { catalog, resolve: (id: string) => {
    const next = currentId(id);
    return !next || allowed(next) ? next : fallback;
  } };
}

export function aiChatPresetChoices(
  preset: AiChatPreset, models: readonly AiChatModel[], hidden: readonly string[], configured: boolean, loading: boolean,
) {
  const model = models.find(item => item.id === preset.model && !item.id.endsWith("-batch"));
  const offered = knownEfforts(model?.reasoningEfforts) ?? (model?.reasoning === false ? [] : null);
  const problem = preset.provider !== "vercel" ? "Provider unavailable. Edit this preset to use Vercel AI Gateway."
    : !configured ? "Add a Vercel AI Gateway key in AI Chat settings."
    : hidden.includes(preset.model) ? "Model disabled. Enable it in AI Chat settings."
    : loading ? "Checking available models…"
    : !models.length ? "Could not verify models. Refresh the Gateway catalog."
    : !model ? "Model unavailable. Choose another model."
    : preset.thinking && (!isThinkingLevel(preset.thinking) || !thinkingAllowed(offered, preset.thinking))
      ? "Thinking level unavailable for this model. Edit the preset."
      : null;
  return { offered, problem };
}

export function presetChoices(preset: AgentPreset, settings: Pick<AgentSettings, "models" | "hiddenModels" | "modelIgnore">,
  catalog: Catalog, advertised: readonly SessionModelCatalog[] | null) {
  const { provider, model, thinking } = preset;
  const data = providerModels(provider, settings.models[provider] ?? "", catalog[provider] ?? [], advertised, catalog, settings.modelIgnore);
  // A retired default can still appear in settings. Only offer live options once discovery finishes.
  const choices = composerModels(data.accessible ? { ...data, rows: data.quotes } : data, settings.hiddenModels[provider]);
  const selected = choices.catalog.find(row => row.id === model);
  const offered = offeredThinking(advertised, provider, model) ?? knownEfforts(selected?.reasoningEfforts)
    ?? (selected?.reasoning === false ? [] : null);
  const unavailable = choices.resolve(model) !== model;
  const problem = unavailable ? "Choose an available model." : !thinkingAllowed(offered, thinking) ? "Choose a supported thinking level." : null;
  return { models: choices.catalog, offered, problem, ignored: data.ignored };
}

/** Output price per million tokens, used to color a model. */
export function priceTone(outputPerMillion: number) {
  if (outputPerMillion <= 2) return "emerald" as const;
  if (outputPerMillion <= 10) return "sky" as const;
  if (outputPerMillion <= 30) return "amber" as const;
  return "rose" as const;
}

export function tokenPrice(value: number) {
  if (!Number.isFinite(value)) return "";
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : value >= 1 ? 2 : 3;
  const text = digits ? value.toFixed(digits).replace(/\.?0+$/, "") : value.toFixed(0);
  return `$${text}`;
}
