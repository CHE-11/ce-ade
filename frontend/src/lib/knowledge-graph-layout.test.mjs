import assert from "node:assert/strict";
import test from "node:test";
import * as graph from "./knowledge-graph-layout.ts";

test("a dense vault with hubs and orphans has no stacked notes or rows pinned to the border", () => {
  const ids = Array.from({ length: 220 }, (_, i) => String(i));
  const links = ids.slice(5, 160).map((to, i) => ({ from: ids[i % 5], to }));
  const points = graph.forceLayout(ids, links, 320, 280);
  assert.deepEqual(points.map(p => p.id), ids);
  const distances = points.flatMap((p, i) => points.slice(i + 1).map(q => Math.hypot(p.x - q.x, p.y - q.y)));
  assert.ok(Math.min(...distances) >= 30, "each note needs its own space before fitting the view");
  for (const axis of ["x", "y"]) {
    assert.ok(new Set(points.map(p => p[axis])).size > ids.length * 0.95);
  }
});

test("fit centers a lone note and keeps the whole graph inside resized panes", () => {
  for (const size of [{ width: 280, height: 600 }, { width: 1100, height: 420 }]) {
    assert.deepEqual(graph.fitGraph([], size), []);
    assert.deepEqual(graph.fitGraph([{ x: -120, y: 32 }], size), [{ x: 0, y: 0 }]);
    const points = graph.forceLayout(["a", "b", "c"], [{ from: "b", to: "hidden" }]);
    for (const p of graph.fitGraph(points, size)) {
      assert.ok(Math.abs(p.x) <= size.width / 2 - 30);
      assert.ok(Math.abs(p.y) <= size.height / 2 - 30);
    }
  }
});

test("zoom preserves the pointer location after panning, including at the limits", () => {
  const view = { zoom: 2, x: -80, y: 36 };
  const pointer = { x: 70, y: -4 };
  for (const factor of [0.01, 0.8, 1.25, 100]) {
    const next = graph.zoomAt(view, factor, pointer);
    assert.ok(next.zoom >= 0.25 && next.zoom <= 32);
    for (const axis of ["x", "y"]) {
      assert.equal((pointer[axis] - next[axis]) / next.zoom, (pointer[axis] - view[axis]) / view.zoom);
    }
  }
});

test("titles stay inside the pane, clear dots and each other, and yield to the active note", () => {
  const size = { width: 520, height: 360 };
  const points = Array.from({ length: 40 }, (_, i) => ({
    id: String(i), x: 16 + i % 8 * 68, y: 12 + Math.floor(i / 8) * 82,
    priority: i === 17 ? Infinity : 0, labelWidth: 164,
  }));
  const labels = graph.graphLabels(points, size);
  assert.ok(labels.has("17"));
  assert.ok(labels.size > 1 && labels.size < points.length);
  for (const [id, a] of labels) {
    assert.ok(a.x >= 0 && a.y >= 0 && a.x + a.width <= size.width && a.y + a.height <= size.height);
    for (const p of points) {
      assert.ok(p.x + 6 <= a.x || p.x - 6 >= a.x + a.width || p.y + 6 <= a.y || p.y - 6 >= a.y + a.height);
    }
    for (const [other, b] of labels) {
      if (id !== other) assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
    }
  }
});
