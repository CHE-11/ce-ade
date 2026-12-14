export type ModelProviderGroup = { id: string; label: string };

const SLUG_LABELS: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  "google-vertex": "Google",
  "google-ai-studio": "Google",
  gemini: "Google",
  vertex: "Google",
  xai: "xAI",
  "x-ai": "xAI",
  meta: "Meta",
  "meta-llama": "Meta",
  mistral: "Mistral",
  mistralai: "Mistral",
  deepseek: "DeepSeek",
  cohere: "Cohere",
  amazon: "Amazon",
  "amazon-bedrock": "Amazon",
  bedrock: "Amazon",
  qwen: "Alibaba",
  alibaba: "Alibaba",
  perplexity: "Perplexity",
  groq: "Groq",
  fireworks: "Fireworks",
  "fireworks-ai": "Fireworks",
  together: "Together",
  "together-ai": "Together",
  nvidia: "NVIDIA",
  microsoft: "Microsoft",
  azure: "Microsoft",
  moonshot: "Moonshot",
  moonshotai: "Moonshot",
  zhipu: "Zhipu",
  zai: "Zhipu",
  minimax: "MiniMax",
  inception: "Inception",
  cursor: "Cursor",
};

const PREFIXES: { test: RegExp; id: string; label: string }[] = [
  { test: /^(gpt-|o[134](?:-|$)|chatgpt|codex)/, id: "openai", label: "OpenAI" },
  { test: /^claude/, id: "anthropic", label: "Anthropic" },
  { test: /^(gemini|gemma)/, id: "google", label: "Google" },
  { test: /^grok/, id: "xai", label: "xAI" },
  { test: /^llama/, id: "meta", label: "Meta" },
  { test: /^(mistral|codestral|pixtral|ministral|devstral)/, id: "mistral", label: "Mistral" },
  { test: /^deepseek/, id: "deepseek", label: "DeepSeek" },
  { test: /^(command-|c4ai-|cohere)/, id: "cohere", label: "Cohere" },
  { test: /^nova-/, id: "amazon", label: "Amazon" },
  { test: /^qwen/, id: "qwen", label: "Alibaba" },
];

function titleSlug(slug: string) {
  const known = SLUG_LABELS[slug];
  if (known) return known;
  return slug
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** The company behind a model id. `openai/gpt-4o` and `gpt-4o` both land in OpenAI. */
export function modelProviderGroup(id: string): ModelProviderGroup {
  const raw = id.trim();
  const slash = raw.indexOf("/");
  if (slash > 0) {
    const slug = raw.slice(0, slash).toLowerCase();
    return { id: slug, label: titleSlug(slug) };
  }
  const key = raw.toLowerCase();
  for (const prefix of PREFIXES) {
    if (prefix.test.test(key)) return { id: prefix.id, label: prefix.label };
  }
  return { id: "other", label: "Other" };
}

/** Groups models by provider. Groups are alphabetical, with Other last. Order inside a group is unchanged. */
export function groupModelsByProvider<T extends { id: string }>(models: readonly T[]) {
  const buckets = new Map<string, { group: ModelProviderGroup; models: T[] }>();
  for (const model of models) {
    const group = modelProviderGroup(model.id);
    const bucket = buckets.get(group.id);
    if (bucket) bucket.models.push(model);
    else buckets.set(group.id, { group, models: [model] });
  }
  return [...buckets.values()].sort((left, right) => {
    if (left.group.id === "other") return 1;
    if (right.group.id === "other") return -1;
    return left.group.label.localeCompare(right.group.label);
  });
}
