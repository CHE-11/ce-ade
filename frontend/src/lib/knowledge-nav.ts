export type KnowledgeNavEntry = {
  paneId: string;
  path: string;
};

export type KnowledgeNav = {
  stack: KnowledgeNavEntry[];
  index: number;
};

export function emptyNav(): KnowledgeNav {
  return { stack: [], index: -1 };
}

export function pushNav(nav: KnowledgeNav, entry: KnowledgeNavEntry) {
  const current = nav.stack[nav.index];
  if (current && current.paneId === entry.paneId && current.path === entry.path) return nav;
  const stack = nav.stack.slice(0, nav.index + 1);
  stack.push(entry);
  return { stack, index: stack.length - 1 };
}

export function moveNav(nav: KnowledgeNav, delta: number) {
  const index = nav.index + delta;
  if (index < 0 || index >= nav.stack.length) return null;
  return { nav: { ...nav, index }, entry: nav.stack[index] };
}
