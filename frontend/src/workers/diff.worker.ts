import { fileChangeView, gutterMarks } from "../lib/diff-kernel";
import { diffLines } from "../lib/line-diff";
import type { DiffRequest } from "../lib/diff-jobs";

self.onmessage = ({ data }: MessageEvent<DiffRequest>) => {
  const { kind, left, right } = data;
  if (kind === "stats") {
    let additions = 0, deletions = 0;
    for (const row of diffLines(left,right,false)) {
      if (row.kind === "same") continue;
      if (row.remote !== null) deletions++;
      if (row.stash !== null) additions++;
    }
    self.postMessage({ additions, deletions });
    return;
  }
  const result = kind === "card" ? fileChangeView(left, right)
    : kind === "gutter" ? gutterMarks(left, right)
    : diffLines(left, right);
  self.postMessage(result);
};
