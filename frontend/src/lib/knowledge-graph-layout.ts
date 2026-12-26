export type GraphNode = {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
};

export type GraphLink = { from: string; to: string };

export function forceLayout(ids: readonly string[], links: readonly GraphLink[], width: number, height: number, steps = 80) {
  const nodes: GraphNode[] = ids.map((id, index) => {
    const angle = (Math.PI * 2 * index) / Math.max(ids.length, 1);
    const radius = Math.min(width, height) * 0.32;
    return {
      id,
      x: width / 2 + Math.cos(angle) * radius,
      y: height / 2 + Math.sin(angle) * radius,
      vx: 0,
      vy: 0,
    };
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const area = Math.max(width * height, 1);
  const k = Math.sqrt(area / Math.max(nodes.length, 1));
  for (let step = 0; step < steps; step += 1) {
    const cool = 1 - step / steps;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const left = nodes[i];
        const right = nodes[j];
        let dx = left.x - right.x;
        let dy = left.y - right.y;
        let dist = Math.hypot(dx, dy) || 0.01;
        const force = (k * k) / dist;
        dx = (dx / dist) * force;
        dy = (dy / dist) * force;
        left.vx += dx;
        left.vy += dy;
        right.vx -= dx;
        right.vy -= dy;
      }
    }
    for (const link of links) {
      const from = byId.get(link.from);
      const to = byId.get(link.to);
      if (!from || !to) continue;
      let dx = to.x - from.x;
      let dy = to.y - from.y;
      const dist = Math.hypot(dx, dy) || 0.01;
      const force = (dist * dist) / k;
      dx = (dx / dist) * force * 0.08;
      dy = (dy / dist) * force * 0.08;
      from.vx += dx;
      from.vy += dy;
      to.vx -= dx;
      to.vy -= dy;
    }
    for (const node of nodes) {
      node.vx += (width / 2 - node.x) * 0.01;
      node.vy += (height / 2 - node.y) * 0.01;
      node.x += Math.max(-12, Math.min(12, node.vx * cool));
      node.y += Math.max(-12, Math.min(12, node.vy * cool));
      node.vx *= 0.6;
      node.vy *= 0.6;
      node.x = Math.max(16, Math.min(width - 16, node.x));
      node.y = Math.max(16, Math.min(height - 16, node.y));
    }
  }
  return nodes;
}

export function localGraphIds(active: string, links: readonly GraphLink[], depth = 1) {
  const keep = new Set(active ? [active] : []);
  for (let hop = 0; hop < depth; hop += 1) {
    const frontier = [...keep];
    for (const link of links) {
      if (frontier.includes(link.from)) keep.add(link.to);
      if (frontier.includes(link.to)) keep.add(link.from);
    }
  }
  return keep;
}
