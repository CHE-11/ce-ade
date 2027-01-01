const BLOCK = 64;

// Immutable local prefix sums let a streamed tail or measured row replace
// one block without changing the layout still used by the committed view.
export function buildLayout(
  length: number, height: (i: number) => number, gap: number,
  previous?: TranscriptLayout, reused = 0, dirty?: ReadonlySet<number>,
): TranscriptLayout {
  const blocks: number[][] = [];
  const starts = [0];
  for (let i = 0; i < length; i += BLOCK) {
    const end = Math.min(length, i + BLOCK);
    const b = blocks.length;
    let sums = previous?.blocks[b];
    if (!sums || previous?.gap !== gap || end > reused || sums.length !== end - i + 1 || dirty?.has(b)) {
      sums = [0];
      for (let j = i; j < end; j++) sums.push(sums[j - i] + height(j) + gap);
    }
    blocks.push(sums);
    starts.push(starts[b] + sums[sums.length - 1]);
  }
  return { blocks, starts, length, gap };
}

export type TranscriptLayout = { blocks: number[][]; starts: number[]; length: number; gap: number };
export function layoutBlock(index: number) { return Math.floor(index / BLOCK); }

export function rowOffset(layout: TranscriptLayout, index: number) {
  if (index >= layout.length) return layout.starts[layout.blocks.length] - (layout.length ? layout.gap : 0);
  const b = layoutBlock(index);
  return layout.starts[b] + layout.blocks[b][index % BLOCK];
}

export function visibleRange(layout: TranscriptLayout, top: number, viewport: number, overscan = 6) {
  const total = rowOffset(layout, layout.length);
  function lowerBound(y: number) {
    let lo = 0, hi = layout.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rowOffset(layout, mid) < y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  const first = top > total ? layout.length : Math.max(0, lowerBound(top) - 1);
  const start = Math.max(0, first - overscan);
  const end = Math.min(layout.length, Math.max(first, lowerBound(top + viewport)) + overscan);
  return { start, end, padTop: rowOffset(layout, start), padBottom: total - rowOffset(layout, end) };
}
