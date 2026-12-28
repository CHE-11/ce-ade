import type { SearchOptions } from "../../../types/workbench";
import type { VaultNote } from "../lib/knowledge-index";
import { highlightSearchHit, searchHighlights, searchVault, type SearchNote } from "../lib/knowledge-search";

type Request = { notes: (SearchNote & Pick<VaultNote, "headings">)[]; query: string; options: SearchOptions };
export type SearchResponse = {
  hits: { path: string; line: number; snippet: string; heading: string; highlights?: ReturnType<typeof highlightSearchHit> }[];
  error: string;
};

self.onmessage = ({ data }: MessageEvent<Request>) => {
  try {
    // Keep user regexes inside the same timeout as the search itself.
    const highlight = searchHighlights(data.query, data.options);
    const hits = searchVault(data.notes, data.query, data.options).map(({ note, snippet, line }) => {
      const heading = note.headings.reduce((last, item) => item.line <= line ? item.text : last, "");
      return { path: note.path, snippet, line, heading, highlights: highlightSearchHit(highlight, note, heading, snippet) };
    });
    self.postMessage({ hits, error: "" } satisfies SearchResponse);
  } catch (error) {
    self.postMessage({ hits: [], error: error instanceof Error ? error.message : String(error) } satisfies SearchResponse);
  }
};
