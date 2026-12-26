import type { ModelsDevCatalog, ModelsDevModel, ModelsDevOffer } from "../../../types/git";

export const MODELS_DEV_CATALOG_URL = "https://models.dev/catalog.json";
export const MODELS_DEV_SITE = "https://models.dev";

export type EnabledFilter = "all" | "enabled" | "disabled";
export type WeightsFilter = "all" | "open" | "closed";
export type FlagFilter = "all" | "yes" | "no";
export type ModelsSortKey =
  | "enabled"
  | "name"
  | "lab"
  | "providers"
  | "context"
  | "outputLimit"
  | "input"
  | "reasoning"
  | "toolCall"
  | "structured"
  | "temperature"
  | "openWeights"
  | "price"
  | "releaseDate"
  | "lastUpdated";

export type ModelsCatalogQuery = {
  search: string;
  enabled: EnabledFilter;
  lab: string;
  reasoning: FlagFilter;
  toolCall: FlagFilter;
  structured: FlagFilter;
  temperature: FlagFilter;
  weights: WeightsFilter;
  input: string;
  sort: ModelsSortKey;
  direction: "asc" | "desc";
  groupByLab: boolean;
};

export const DEFAULT_MODELS_QUERY: ModelsCatalogQuery = {
  search: "",
  enabled: "all",
  lab: "",
  reasoning: "all",
  toolCall: "all",
  structured: "all",
  temperature: "all",
  weights: "all",
  input: "",
  sort: "lastUpdated",
  direction: "desc",
  groupByLab: false,
};

const LAB_LABELS: Record<string, string> = {
  abacusai: "Abacus.AI",
  affine: "Affine",
  aisingapore: "AI Singapore",
  allenai: "Ai2",
  ai21: "AI21",
  "aion-labs": "Aion Labs",
  "aleph-alpha": "Aleph Alpha",
  alibaba: "Alibaba",
  amazon: "Amazon",
  "anthracite-org": "Anthracite",
  anthropic: "Anthropic",
  apodex: "Apodex",
  "arcee-ai": "Arcee AI",
  "ath-maas": "ATH-MaaS",
  baai: "BAAI",
  baichuan: "Baichuan",
  baidu: "Baidu",
  "black-forest-labs": "Black Forest Labs",
  "bytedance-seed": "ByteDance Seed",
  canopylabs: "Canopy Labs",
  cloudflare: "Cloudflare",
  cognitivecomputations: "Cognitive Computations",
  cohere: "Cohere",
  deepreinforce: "DeepReinforce",
  deepseek: "DeepSeek",
  "elorian-labs": "Elorian",
  essentialai: "Essential AI",
  fireworks: "Fireworks AI",
  gnani: "Gnani AI",
  google: "Google",
  gryphe: "Gryphe",
  huawei: "Huawei",
  ibm: "IBM",
  inception: "Inception",
  inclusionai: "inclusionAI",
  "inference-net": "Inference.net",
  kwaipilot: "Kwaipilot",
  levanto: "Levanto Labs",
  lightonai: "LightOn",
  liquid: "Liquid AI",
  "literal-labs": "Literal Labs",
  magicpath: "MagicPath",
  mancer: "Mancer",
  meituan: "Meituan",
  meragpt: "meraGPT",
  meta: "Meta",
  microsoft: "Microsoft",
  mindlab: "Mind Lab",
  minimax: "MiniMax",
  mistral: "Mistral AI",
  mixedbread: "Mixedbread",
  moondream: "Moondream",
  moonshotai: "Moonshot AI",
  morph: "Morph",
  "motif-technologies": "Motif Technologies",
  "nace-ai": "Nace.AI",
  "nex-agi": "Nex AGI",
  nousresearch: "Nous Research",
  nvidia: "NVIDIA",
  openai: "OpenAI",
  openbmb: "OpenBMB",
  opendatalab: "OpenDataLab",
  ovh: "OVHcloud",
  paddlepaddle: "PaddlePaddle",
  paperinstruments: "Paper Instruments",
  "particle-ai": "Particle",
  perceptron: "Perceptron",
  perplexity: "Perplexity",
  phocinae: "Phocinae",
  "pipecat-ai": "Pipecat",
  poolside: "Poolside",
  "prime-intellect": "Prime Intellect",
  "prism-ml": "PrismML",
  quiverai: "QuiverAI",
  radixark: "RadixArk",
  recursive: "Recursive",
  reflection: "Reflection",
  rekaai: "Reka",
  relace: "Relace",
  respan: "Respan",
  ricursiveai: "Ricursive Intelligence",
  sakana: "Sakana AI",
  sao10k: "Sao10K",
  sarvam: "Sarvam AI",
  sdaia: "SDAIA",
  sensenova: "SenseNova (China)",
  xai: "xAI",
  stepfun: "StepFun",
  subquadratic: "Subquadratic",
  "substrate-ai": "Substrate AI",
  "swiss-ai": "Swiss AI Initiative",
  tencent: "Tencent",
  tether: "Tether",
  thedrummer: "TheDrummer",
  thinkingmachines: "Thinking Machines Lab",
  tngtech: "TNG Technology Consulting",
  trendyol: "Trendyol",
  typesafe: "TypeSafe",
  unbiased: "UnbiasedAI",
  undi95: "Undi95",
  upstage: "Upstage",
  vispark: "Vispark",
  vivgrid: "Vivgrid",
  writer: "Writer",
  xiaofengalg: "Xiaofengalg",
  xiaomi: "Xiaomi",
  zhipuai: "Zhipu AI",
};

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Json : null;
}

function asString(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function asBool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asStringList(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
}

function titleSlug(slug: string) {
  return slug
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function labLabel(labId: string, providerName?: string) {
  const id = labId.trim().toLowerCase();
  return LAB_LABELS[id] || providerName?.trim() || titleSlug(id) || labId;
}

export function labLogoUrl(labId: string) {
  return `https://models.dev/logos/${encodeURIComponent(labId)}.svg`;
}

export function modelPageUrl(id: string) {
  return `${MODELS_DEV_SITE}/models/${id.split("/").map(encodeURIComponent).join("/")}`;
}

function flagValue(value: boolean | null) {
  return value == null ? "-" : value ? "Yes" : "No";
}

export function formatFlag(value: boolean | null) {
  return flagValue(value);
}

export function formatCount(value: number | null) {
  return value == null ? "-" : value.toLocaleString("en-US");
}

export function formatPrice(input: number | null, output: number | null) {
  if (input == null && output == null) return "-";
  const part = (value: number | null) => {
    if (value == null) return "-";
    const digits = value >= 100 ? 0 : value >= 10 ? 1 : value >= 1 ? 2 : 4;
    return `$${value.toFixed(digits).replace(/\.?0+$/, "")}`;
  };
  return `${part(input)} / ${part(output)}`;
}

function costOf(model: Json) {
  const cost = asRecord(model.cost);
  return {
    input: asNumber(cost?.input),
    output: asNumber(cost?.output),
  };
}

function limitOf(model: Json, key: "context" | "output") {
  return asNumber(asRecord(model.limit)?.[key]);
}

function modalitiesOf(model: Json) {
  return asStringList(asRecord(model.modalities)?.input);
}

function weightsUrlOf(model: Json) {
  const weights = Array.isArray(model.weights) ? model.weights : [];
  for (const entry of weights) {
    const url = asString(asRecord(entry)?.url);
    if (url) return url;
  }
  return null;
}

function mergeFlag(current: boolean | null, next: boolean | null) {
  if (next == null) return current;
  if (current == null) return next;
  return current || next;
}

/** Turns models.dev `catalog.json` into the rows the Models panel shows. */
export function parseModelsDevCatalog(raw: unknown): ModelsDevCatalog {
  const root = asRecord(raw);
  const models = asRecord(root?.models);
  const providers = asRecord(root?.providers);
  if (!models || !providers) throw new Error("The models.dev catalog was missing models or providers.");

  const providerNames = new Map<string, string>();
  for (const [id, entry] of Object.entries(providers)) {
    const name = asString(asRecord(entry)?.name);
    if (name) providerNames.set(id, name);
  }

  const offers = new Map<string, ModelsDevOffer[]>();
  const structured = new Map<string, boolean | null>();
  for (const [providerId, entry] of Object.entries(providers)) {
    const provider = asRecord(entry);
    const listed = asRecord(provider?.models);
    if (!listed) continue;
    const providerName = providerNames.get(providerId) || titleSlug(providerId);
    for (const [key, value] of Object.entries(listed)) {
      const model = asRecord(value);
      if (!model) continue;
      const modelId = asString(model.id) || key;
      const canonical = asString(model.canonical_model_id)
        || (models[`${providerId}/${modelId}`] ? `${providerId}/${modelId}` : "")
        || (models[modelId] ? modelId : "");
      if (!canonical || !models[canonical]) continue;
      const price = costOf(model);
      const list = offers.get(canonical) ?? [];
      list.push({
        provider: providerId,
        providerName,
        modelId,
        inputPrice: price.input,
        outputPrice: price.output,
      });
      offers.set(canonical, list);
      structured.set(canonical, mergeFlag(structured.get(canonical) ?? null, asBool(model.structured_output)));
    }
  }

  const rows: ModelsDevModel[] = [];
  for (const [key, value] of Object.entries(models)) {
    const model = asRecord(value);
    if (!model) continue;
    const id = asString(model.id) || key;
    if (!id) continue;
    const labId = id.includes("/") ? id.slice(0, id.indexOf("/")) : "other";
    const list = (offers.get(id) ?? []).sort((left, right) => left.providerName.localeCompare(right.providerName) || left.modelId.localeCompare(right.modelId));
    const priced = list.filter((offer) => offer.inputPrice != null || offer.outputPrice != null);
    const inputPrice = priced.reduce<number | null>((min, offer) => offer.inputPrice == null ? min : min == null ? offer.inputPrice : Math.min(min, offer.inputPrice), null);
    const outputPrice = priced.reduce<number | null>((min, offer) => offer.outputPrice == null ? min : min == null ? offer.outputPrice : Math.min(min, offer.outputPrice), null);
    rows.push({
      id,
      name: asString(model.name) || id,
      description: asString(model.description),
      family: asString(model.family) || null,
      labId,
      lab: labLabel(labId, providerNames.get(labId)),
      providers: list.length,
      context: limitOf(model, "context"),
      outputLimit: limitOf(model, "output"),
      input: modalitiesOf(model),
      reasoning: asBool(model.reasoning),
      toolCall: asBool(model.tool_call),
      structured: asBool(model.structured_output) ?? structured.get(id) ?? null,
      temperature: asBool(model.temperature),
      openWeights: model.open_weights === true,
      weightsUrl: weightsUrlOf(model),
      inputPrice,
      outputPrice,
      releaseDate: asString(model.release_date) || null,
      lastUpdated: asString(model.last_updated) || null,
      offers: list,
    });
  }

  rows.sort((left, right) => (right.lastUpdated ?? "").localeCompare(left.lastUpdated ?? "") || left.name.localeCompare(right.name));
  return { models: rows };
}

function matchesFlag(value: boolean | null, filter: FlagFilter) {
  if (filter === "all") return true;
  if (filter === "yes") return value === true;
  return value === false;
}

const searchHaystackCache = new WeakMap<ModelsDevModel, string>();

function searchHaystack(model: ModelsDevModel) {
  const cached = searchHaystackCache.get(model);
  if (cached !== undefined) return cached;
  const haystack = [
    model.name,
    model.id,
    model.lab,
    model.labId,
    model.family ?? "",
    model.description,
    model.input.join(" "),
    ...model.offers.map((offer) => `${offer.provider} ${offer.providerName} ${offer.modelId}`),
  ].join(" ").toLowerCase();
  searchHaystackCache.set(model, haystack);
  return haystack;
}

export function modelMatchKey(value: string) {
  return value.trim().toLowerCase().replace(/^.*\//, "").replace(/[^a-z0-9]+/g, "-").replace(/-$/, "");
}

type CatalogKeySource = Pick<ModelsDevModel, "id" | "name" | "offers">;
const catalogModelKeysCache = new WeakMap<CatalogKeySource, {
  id: string;
  name: string;
  offers: readonly ModelsDevOffer[];
  keys: Set<string>;
}>();

export function catalogModelKeys(model: CatalogKeySource) {
  const cached = catalogModelKeysCache.get(model);
  if (cached && cached.id === model.id && cached.name === model.name && cached.offers === model.offers) {
    return cached.keys;
  }
  const keys = new Set<string>();
  const add = (value: string) => {
    const raw = value.trim().toLowerCase();
    if (!raw) return;
    keys.add(raw);
    keys.add(raw.replace(/^.*\//, ""));
    const normalized = modelMatchKey(raw);
    if (normalized) keys.add(normalized);
  };
  add(model.id);
  add(model.name);
  for (const offer of model.offers) add(offer.modelId);
  catalogModelKeysCache.set(model, { id: model.id, name: model.name, offers: model.offers, keys });
  return keys;
}

export function agentModelKeys(model: { id: string; name?: string }) {
  const keys = new Set<string>();
  const add = (value: string) => {
    const raw = value.trim().toLowerCase();
    if (!raw) return;
    keys.add(raw);
    keys.add(raw.replace(/^.*\//, ""));
    const normalized = modelMatchKey(raw);
    if (normalized) keys.add(normalized);
  };
  add(model.id);
  if (model.name) add(model.name);
  return keys;
}

export function catalogMatchesAgentModel(model: Pick<ModelsDevModel, "id" | "name" | "offers">, agentModel: { id: string; name?: string }) {
  const catalog = catalogModelKeys(model);
  for (const key of agentModelKeys(agentModel)) {
    if (catalog.has(key)) return true;
  }
  return false;
}

export function matchCatalogAgentModels<T extends { id: string; name?: string }>(
  models: readonly ModelsDevModel[],
  agentModels: readonly T[],
): Map<string, T[]> {
  const matched = new Map<string, T[]>();
  if (!models.length || !agentModels.length) return matched;
  const byKey = new Map<string, number[]>();
  for (let index = 0; index < agentModels.length; index += 1) {
    for (const key of agentModelKeys(agentModels[index])) {
      const list = byKey.get(key);
      if (list) list.push(index);
      else byKey.set(key, [index]);
    }
  }
  for (const model of models) {
    let indices: number[] | null = null;
    for (const key of catalogModelKeys(model)) {
      const hits = byKey.get(key);
      if (!hits) continue;
      indices ??= [];
      for (const index of hits) {
        if (!indices.includes(index)) indices.push(index);
      }
    }
    if (indices && indices.length > 0) {
      if (indices.length > 1) indices.sort((left, right) => left - right);
      matched.set(model.id, indices.map((index) => agentModels[index]));
    }
  }
  return matched;
}

export function enabledCatalogIds(models: readonly ModelsDevModel[], agentModels: readonly { id: string; name?: string }[]) {
  const enabled = new Set<string>();
  if (!agentModels.length) return enabled;
  const keys = new Set<string>();
  for (const model of agentModels) {
    for (const key of agentModelKeys(model)) keys.add(key);
  }
  for (const model of models) {
    for (const key of catalogModelKeys(model)) {
      if (keys.has(key)) {
        enabled.add(model.id);
        break;
      }
    }
  }
  return enabled;
}

export function isModelEnabled(id: string, enabled: ReadonlySet<string>) {
  return enabled.has(id);
}

export function filterModels(models: readonly ModelsDevModel[], query: ModelsCatalogQuery, enabledIds: ReadonlySet<string>) {
  const needle = query.search.trim().toLowerCase();
  return models.filter((model) => {
    const enabled = isModelEnabled(model.id, enabledIds);
    if (query.enabled === "enabled" && !enabled) return false;
    if (query.enabled === "disabled" && enabled) return false;
    if (query.lab && model.labId !== query.lab) return false;
    if (!matchesFlag(model.reasoning, query.reasoning)) return false;
    if (!matchesFlag(model.toolCall, query.toolCall)) return false;
    if (!matchesFlag(model.structured, query.structured)) return false;
    if (!matchesFlag(model.temperature, query.temperature)) return false;
    if (query.weights === "open" && !model.openWeights) return false;
    if (query.weights === "closed" && model.openWeights) return false;
    if (query.input && !model.input.includes(query.input)) return false;
    if (needle && !searchHaystack(model).includes(needle)) return false;
    return true;
  });
}

function compareText(left: string | null, right: string | null) {
  return (left ?? "").localeCompare(right ?? "");
}

function compareNumber(left: number | null, right: number | null) {
  if (left == null && right == null) return 0;
  if (left == null) return 1;
  if (right == null) return -1;
  return left - right;
}

function compareFlag(left: boolean | null, right: boolean | null) {
  const rank = (value: boolean | null) => value == null ? -1 : value ? 1 : 0;
  return rank(left) - rank(right);
}

export function sortModels(models: readonly ModelsDevModel[], query: Pick<ModelsCatalogQuery, "sort" | "direction">, enabledIds: ReadonlySet<string>) {
  const direction = query.direction === "asc" ? 1 : -1;
  return [...models].sort((left, right) => {
    let result = 0;
    switch (query.sort) {
      case "enabled":
        result = Number(isModelEnabled(left.id, enabledIds)) - Number(isModelEnabled(right.id, enabledIds));
        break;
      case "name":
        result = compareText(left.name, right.name);
        break;
      case "lab":
        result = compareText(left.lab, right.lab);
        break;
      case "providers":
        result = left.providers - right.providers;
        break;
      case "context":
        result = compareNumber(left.context, right.context);
        break;
      case "outputLimit":
        result = compareNumber(left.outputLimit, right.outputLimit);
        break;
      case "input":
        result = compareText(left.input.join(" "), right.input.join(" "));
        break;
      case "reasoning":
        result = compareFlag(left.reasoning, right.reasoning);
        break;
      case "toolCall":
        result = compareFlag(left.toolCall, right.toolCall);
        break;
      case "structured":
        result = compareFlag(left.structured, right.structured);
        break;
      case "temperature":
        result = compareFlag(left.temperature, right.temperature);
        break;
      case "openWeights":
        result = Number(left.openWeights) - Number(right.openWeights);
        break;
      case "price":
        result = compareNumber(left.inputPrice, right.inputPrice);
        break;
      case "releaseDate":
        result = compareText(left.releaseDate, right.releaseDate);
        break;
      case "lastUpdated":
        result = compareText(left.lastUpdated, right.lastUpdated);
        break;
    }
    return result * direction || left.name.localeCompare(right.name);
  });
}

export function visibleModels(models: readonly ModelsDevModel[], query: ModelsCatalogQuery, enabledIds: ReadonlySet<string>) {
  return sortModels(filterModels(models, query, enabledIds), query, enabledIds);
}

export function groupModelsByLab(models: readonly ModelsDevModel[]) {
  const groups = new Map<string, { id: string; label: string; models: ModelsDevModel[] }>();
  for (const model of models) {
    const group = groups.get(model.labId) ?? { id: model.labId, label: model.lab, models: [] };
    group.models.push(model);
    groups.set(model.labId, group);
  }
  return [...groups.values()].sort((left, right) => left.label.localeCompare(right.label));
}

export function catalogLabs(models: readonly ModelsDevModel[]) {
  const labs = new Map<string, string>();
  for (const model of models) labs.set(model.labId, model.lab);
  return [...labs.entries()].map(([id, label]) => ({ id, label })).sort((left, right) => left.label.localeCompare(right.label));
}

export function catalogInputs(models: readonly ModelsDevModel[]) {
  return [...new Set(models.flatMap((model) => model.input))].sort();
}
