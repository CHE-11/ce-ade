import type { SessionState } from "../stores/agents";

type Sessions = Record<string, SessionState>;
type Summary = {
  runningCount: number;
  runningKeys: string;
  runningNames: string;
  records: string;
  menu: Map<string, string>;
};

// Cache only metadata. Retaining an old transcript here would defeat eviction.
const cache = new WeakMap<Sessions, Summary>();

export function sessionSummary(states: Sessions) {
  const cached = cache.get(states);
  if (cached) return cached;
  const keys: string[] = [], names: string[] = [], records: string[] = [];
  const menus = new Map<string, string[]>();
  for (const item of Object.values(states)) {
    if (item.running) {
      keys.push(item.key);
      names.push(item.agent + "\0" + item.name);
    }
    if (item.recordId) records.push(item.key + ":" + item.recordId);
    const menu = menus.get(item.agent) ?? [];
    menu.push(item.name + (item.running ? ":1" : ":0"));
    menus.set(item.agent, menu);
  }
  const summary: Summary = {
    runningCount: keys.length,
    runningKeys: keys.sort().join("|"),
    runningNames: names.sort().join("\n"),
    records: records.join("|"),
    menu: new Map(),
  };
  for (const [agent, menu] of menus) summary.menu.set(agent, menu.sort().join("|"));
  cache.set(states, summary);
  return summary;
}

// Only for updates that change transcript items or file changes. All other
// store writes get a fresh summary on the next read.
export function reuseStreamSummary(before: Sessions, after: Sessions) {
  const cached = cache.get(before);
  if (cached) cache.set(after, cached);
}
