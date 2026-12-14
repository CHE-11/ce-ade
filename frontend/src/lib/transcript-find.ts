export type TranscriptFindHost = {
  virtualRows?: boolean;
  matchRows: (query: string, caseSensitive: boolean) => number[];
  revealRow: (row: number) => void;
};

const hosts = new WeakMap<HTMLElement, TranscriptFindHost>();

export function registerTranscriptFind(root: HTMLElement, host: TranscriptFindHost) {
  hosts.set(root, host);
  return () => {
    if (hosts.get(root) === host) hosts.delete(root);
  };
}

export function transcriptFindHost(root: HTMLElement) {
  return hosts.get(root) ?? null;
}
