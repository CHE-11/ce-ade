import type { ComponentSelection } from "../../../types/git";

// React development builds keep the JSX creation stack on the host fiber.
// Stack positions refer to transformed modules, so only use the file path.
type Fiber = {
  type?: { displayName?: string; name?: string } | string;
  return?: Fiber;
  _debugStack?: Error;
};

export function describeComponent(element: Element): ComponentSelection {
  const key = Object.keys(element).find(name => name.startsWith("__reactFiber$"));
  let fiber: Fiber | undefined = key ? Reflect.get(element, key) : undefined;
  const components: string[] = [];
  let source: string | null = null;
  for (; fiber && components.length < 5; fiber = fiber.return) {
    if (!source) {
      const path = fiber._debugStack?.stack?.match(/\/src\/([\w./-]+\.tsx?)\b/)?.[1];
      if (path && !path.includes("..")) source = "desktop/frontend/src/" + path;
    }
    const type = fiber.type;
    const name = typeof type === "string" ? null : type?.displayName || type?.name;
    if (name && /^[\w$]+$/.test(name) && name !== components.at(-1)) components.push(name.slice(0, 100));
  }
  const id = element.closest("[id]")?.id?.slice(0, 160);
  return {
    element: element.localName + (id ? (element.id ? "#" : " inside #") + id : ""),
    components,
    source,
  };
}

export function componentPrompt(selection: ComponentSelection) {
  const { element, components, source } = selection;
  return "[ce-ade UI] " + [source, components.join(" ← "), element].filter(Boolean).join(" · ") + "\n";
}

let cancel: (() => void) | undefined;

export function pickComponent(signal?: AbortSignal): Promise<ComponentSelection | null> {
  cancel?.();
  return new Promise(resolve => {
    const outline = document.createElement("div");
    outline.id = "dev-component-outline";
    outline.className = "pointer-events-none fixed z-[2147483647] rounded-sm bg-sky-400/15 ring-2 ring-sky-400";
    const label = document.createElement("div");
    label.id = "dev-component-label";
    label.className = "pointer-events-none fixed z-[2147483647] max-w-[90vw] truncate rounded bg-sky-300 px-2 py-1 font-mono text-xs text-zinc-950 shadow-lg";
    label.textContent = "Click a component · Esc to cancel";
    label.style.cssText = "top:12px;left:12px";
    document.body.append(outline, label);
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    function finish(result: ComponentSelection | null) {
      controller.abort();
      clearTimeout(timer);
      outline.remove();
      label.remove();
      cancel = undefined;
      resolve(result);
    }
    cancel = () => finish(null);
    const timer = window.setTimeout(cancel, 60_000);
    signal?.addEventListener("abort", cancel, options);
    function target(event: MouseEvent) {
      const el = event.target;
      if (!(el instanceof Element)) return null;
      return el.closest("button, a, [role=button]") ?? el.closest("svg") ?? el;
    }
    let previous: Element | null = null;
    window.addEventListener("pointermove", event => {
      event.stopImmediatePropagation();
      const el = target(event);
      if (!el) return;
      const rect = el.getBoundingClientRect();
      Object.assign(outline.style, {
        left: rect.left + "px", top: rect.top + "px",
        width: rect.width + "px", height: rect.height + "px",
      });
      if (previous !== el) {
        previous = el;
        const info = describeComponent(el);
        label.textContent = [info.components[0], info.element, "Esc to cancel"].filter(Boolean).join(" · ");
      }
      label.style.left = Math.max(4, Math.min(rect.left, innerWidth - label.offsetWidth - 4)) + "px";
      label.style.top = (rect.top > 34 ? rect.top - 32 : Math.min(innerHeight - 30, rect.bottom + 6)) + "px";
    }, options);
    function block(event: Event) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    for (const name of ["pointerdown", "pointerup", "mousedown", "mouseup", "contextmenu", "auxclick", "dragstart"]) {
      window.addEventListener(name, block, options);
    }
    window.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        block(event);
        finish(null);
      }
    }, options);
    window.addEventListener("click", event => {
      block(event);
      const el = target(event);
      finish(el ? describeComponent(el) : null);
    }, options);
  });
}
