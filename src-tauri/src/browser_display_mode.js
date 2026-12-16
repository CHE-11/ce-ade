// Apps often subscribe before DevTools opens. WebView2 can ignore emulated
// display-mode, in which case changing the matches getter alone fires no event.
(() => {
  if (window !== window.top) return;
  const original = window.matchMedia;
  const queries = new Set();
  const cleanup = new FinalizationRegistry(ref => queries.delete(ref));
  window.matchMedia = function matchMedia(query) {
    const list = original.call(window, query);
    if (/display-mode/i.test(list.media)) {
      const ref = new WeakRef(list);
      queries.add(ref);
      cleanup.register(list, ref);
    }
    return list;
  };
  window.addEventListener("ce-ade-display-mode", () => {
    // A listener may call matchMedia again while handling the change.
    for (const ref of [...queries]) {
      const list = ref.deref();
      if (list) list.dispatchEvent(new MediaQueryListEvent("change", {
        media: list.media, matches: list.matches,
      }));
    }
  });
})();
