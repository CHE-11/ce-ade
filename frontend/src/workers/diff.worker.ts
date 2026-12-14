import { fileChangeView, gutterMarks } from "../lib/diff-kernel";
import { diffLines } from "../lib/line-diff";
import type { DiffRequest } from "../lib/diff-jobs";

self.onmessage = ({ data }: MessageEvent<DiffRequest>) => {
  const { kind, left, right } = data;
  const result = kind === "card" ? fileChangeView(left, right)
    : kind === "gutter" ? gutterMarks(left, right)
    : diffLines(left, right);
  self.postMessage(result);
};
