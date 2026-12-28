export type KnowledgeNavEntry = {
  paneId: string;
  path: string;
  heading?: string;
  scrollTop?: number;
};

export type KnowledgeNav = {
  stack: KnowledgeNavEntry[];
  index: number;
};

export function emptyNav(): KnowledgeNav {
  return { stack: [], index: -1 };
}

export function pushNav(nav: KnowledgeNav, entry: KnowledgeNavEntry, fromScrollTop?: number) {
  const current = nav.stack[nav.index];
  if (current && current.paneId === entry.paneId && current.path === entry.path &&
      (!entry.heading || entry.heading === current.heading)) return nav;
  const stack = nav.stack.slice(0, nav.index + 1);
  if (current && fromScrollTop !== undefined) stack[nav.index] = { ...current, scrollTop: fromScrollTop };
  stack.push(entry);
  return { stack, index: stack.length - 1 };
}

export function rewriteNavPaths(nav: KnowledgeNav, nextPath: (path: string) => string | null): KnowledgeNav {
  const stack: KnowledgeNavEntry[] = [];
  let index = -1;
  nav.stack.forEach((entry, position) => {
    const path = nextPath(entry.path);
    if (path === null) return;
    if (position <= nav.index) index = stack.length;
    stack.push({ ...entry, path });
  });
  return { stack, index };
}

export function moveNav(nav: KnowledgeNav, delta: number) {
  const index = nav.index + delta;
  if (index < 0 || index >= nav.stack.length) return null;
  return { nav: { ...nav, index }, entry: nav.stack[index] };
}

export function bindKnowledgeMouseNav(editor: HTMLElement, navigate: (delta: -1 | 1) => void) {
  function sideButton(event: MouseEvent) {
    if (event.button !== 3 && event.button !== 4) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "mousedown") navigate(event.button === 3 ? -1 : 1);
  }

  let lastTilt = -Infinity;
  let direction = 0;
  function wheel(event: WheelEvent) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (!event.deltaX || event.deltaY) return;
    const delta = event.deltaX < 0 ? -1 : 1;
    // Pixel wheels can emit a burst per click. Leave small trackpad movements alone.
    const repeat = event.deltaMode === 0 && delta === direction && event.timeStamp - lastTilt < 120;
    if (!repeat && event.deltaMode === 0 && Math.abs(event.deltaX) < 40) return;
    event.preventDefault();
    event.stopPropagation();
    lastTilt = event.timeStamp;
    direction = delta;
    if (!repeat) navigate(delta);
  }

  // Capture before Monaco and the webview consume wheel and history actions.
  const options = { capture: true, passive: false };
  editor.addEventListener("wheel", wheel, options);
  editor.addEventListener("mousedown", sideButton, options);
  editor.addEventListener("mouseup", sideButton, options);
  return () => {
    editor.removeEventListener("wheel", wheel, options);
    editor.removeEventListener("mousedown", sideButton, options);
    editor.removeEventListener("mouseup", sideButton, options);
  };
}
