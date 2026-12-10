// Runs inside an editor browser tab. The host appends ceAdeAct({...}).
function ceAdeAct(action) {
  const store = (window.__ceAde = window.__ceAde || { refs: new Map() });
  try {
    if (!action || typeof action !== "object") return { error: "Missing action." };
    if (action.action === "read") return readPage(store);
    if (action.action === "click") return clickPage(store, action);
    if (action.action === "type") return typePage(store, action);
    if (action.action === "press") return pressPage(action);
    if (action.action === "scroll") return scrollPage(action);
    return { error: "Unknown page action." };
  } catch (error) {
    return { error: error && error.message ? String(error.message) : "The page action failed." };
  }
}

function readPage(store) {
  store.refs = new Map();
  const elements = assign(listedControls().slice(0, 80), store);
  const body = document.body ? document.body.innerText || document.body.textContent || "" : "";
  return {
    url: String(location.href || ""),
    title: String(document.title || ""),
    text: clean(body).slice(0, 2500),
    elements,
  };
}

function clickPage(store, action) {
  if (action.ref) {
    const el = store.refs.get(String(action.ref));
    if (!el || !connected(el)) return { error: "That element is gone. Read the page again." };
    return activate(el);
  }
  if (action.text) {
    const needle = norm(action.text);
    if (!needle) return { error: "Pass the control's text." };
    const interesting = collect().filter(interestingControl);
    const exact = interesting.filter((el) => norm(nameOf(el)) === needle);
    if (exact.length === 1) return activate(exact[0]);
    if (exact.length > 1) return ambiguous(exact, store);
    const partial = interesting.filter((el) => norm(nameOf(el)).includes(needle));
    if (partial.length === 1) return activate(partial[0]);
    if (partial.length > 1) return ambiguous(partial, store);
    const leaves = exactLeaves(needle);
    if (leaves.length === 1) return activate(leaves[0]);
    if (leaves.length > 1) return ambiguous(leaves, store);
    return { error: "No control matches that text. Read the page and use a ref." };
  }
  if (Number.isFinite(action.x) && Number.isFinite(action.y)) {
    const el = document.elementFromPoint(Number(action.x), Number(action.y));
    if (!el) return { error: "Nothing is at that point." };
    return activate(el);
  }
  return { error: "Pass ref from read_browser, the control's text, or x and y." };
}

function typePage(store, action) {
  const text = action.text == null ? null : String(action.text);
  if (text == null) return { error: "Pass text to type." };
  const el = fieldFor(store, action);
  if (el.error) return el;
  if (disabled(el)) return { error: "That field is disabled." };
  el.focus();
  const tag = el.tagName.toLowerCase();
  if (el.isContentEditable) {
    el.textContent = text;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
  } else if (tag === "input" || tag === "textarea") {
    setNativeValue(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    return { error: "That element does not accept text." };
  }
  if (action.submit) pressKey(el, "Enter");
  return { typed: true, name: nameOf(el) };
}

function pressPage(action) {
  const name = String(action.press || "");
  if (!keySpec(name)) return { error: "Pass a key such as Enter, Escape, Tab, or ArrowDown." };
  const target = document.activeElement || document.body || document.documentElement;
  if (!target) return { error: "The page has no focused element." };
  pressKey(target, name);
  return { pressed: canonicalKey(name) };
}

function scrollPage(action) {
  const direction = String(action.direction || "down");
  let top = 0;
  let left = 0;
  const amount = Math.max(40, Math.min(2000, Number(action.amount) || 640));
  if (direction === "up") top = -amount;
  else if (direction === "down") top = amount;
  else if (direction === "left") left = -amount;
  else if (direction === "right") left = amount;
  else if (direction === "top") {
    window.scrollTo(0, 0);
    return { scrolled: "top" };
  } else {
    return { error: "Pass direction up, down, left, right, or top." };
  }
  window.scrollBy({ top, left, behavior: "instant" });
  return { scrolled: direction, amount };
}

function listedControls() {
  const controls = collect().filter((el) => interestingControl(el) && visible(el));
  const view = controls.filter(inView);
  const rest = controls.filter((el) => !inView(el));
  return [...view, ...rest];
}

function collect() {
  const out = [];
  let seen = 0;
  const visit = (root) => {
    if (!root || !root.querySelectorAll || seen > 4000) return;
    let nodes = [];
    try {
      nodes = root.querySelectorAll("*");
    } catch {
      return;
    }
    for (const el of nodes) {
      seen += 1;
      if (seen > 4000) return;
      out.push(el);
      if (el.shadowRoot) visit(el.shadowRoot);
      if (el.tagName === "IFRAME" && el.contentDocument) visit(el.contentDocument);
    }
  };
  visit(document);
  return out;
}

function interestingControl(el) {
  const tag = el.tagName.toLowerCase();
  if (tag === "a" || tag === "button" || tag === "input" || tag === "textarea" || tag === "select" || tag === "summary" || tag === "label") {
    return true;
  }
  const role = String(el.getAttribute("role") || "").toLowerCase();
  if (/^(button|link|tab|menuitem|checkbox|radio|switch|textbox|searchbox|combobox)$/.test(role)) return true;
  if (el.isContentEditable) return true;
  const tab = el.getAttribute("tabindex");
  if (tab != null && tab !== "-1") return true;
  try {
    if (getComputedStyle(el).cursor === "pointer") return true;
  } catch {
    return false;
  }
  return false;
}

function visible(el) {
  const rect = box(el);
  if (!rect || rect.width < 2 || rect.height < 2) return false;
  try {
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
  } catch {
    return false;
  }
  return true;
}

function inView(el) {
  const rect = box(el);
  if (!rect) return false;
  const height = window.innerHeight || 800;
  const width = window.innerWidth || 1200;
  return rect.bottom > 0 && rect.right > 0 && rect.top < height && rect.left < width;
}

function exactLeaves(needle) {
  return collect().filter((el) => {
    const text = norm(el.innerText || el.textContent || "");
    if (text !== needle || text.length > 80 || !visible(el)) return false;
    for (const child of el.children || []) {
      if (norm(child.innerText || child.textContent || "") === needle) return false;
    }
    return true;
  });
}

function ambiguous(pool, store) {
  const described = assign(pool.slice(0, 8), store);
  const list = described.map((item) => `${item.ref} ${item.name}`).join("; ");
  return { error: `More than one control matches that text: ${list}. Click a ref.` };
}

function assign(elements, store) {
  return elements.map((el) => {
    const ref = `e${store.refs.size + 1}`;
    store.refs.set(ref, el);
    return {
      ref,
      role: roleOf(el),
      name: nameOf(el),
      disabled: disabled(el),
    };
  });
}

function activate(el) {
  if (disabled(el)) return { error: "That control is disabled." };
  try {
    el.scrollIntoView({ block: "center", inline: "nearest" });
  } catch {
    /* The page can ignore scrolling. */
  }
  const rect = box(el);
  const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
  const x = rect ? rect.left + rect.width / 2 : 0;
  const y = rect ? rect.top + rect.height / 2 : 0;
  const common = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, view };
  const pointer = { ...common, pointerId: 1, pointerType: "mouse", isPrimary: true };
  dispatch(el, view, "pointerdown", pointer, true);
  dispatch(el, view, "mousedown", common, false);
  dispatch(el, view, "pointerup", pointer, true);
  dispatch(el, view, "mouseup", common, false);
  dispatch(el, view, "click", common, false);
  return { clicked: true, name: nameOf(el) || roleOf(el) };
}

function dispatch(target, view, type, init, pointer) {
  const Ctor = pointer ? view.PointerEvent : view.MouseEvent;
  if (typeof Ctor === "function") {
    target.dispatchEvent(new Ctor(type, init));
    return;
  }
  if (type === "click" && typeof target.click === "function") target.click();
}

function fieldFor(store, action) {
  if (action.ref) {
    const el = store.refs.get(String(action.ref));
    if (!el || !connected(el)) return { error: "That element is gone. Read the page again." };
    return el;
  }
  const needle = norm(action.field || "");
  if (!needle) return { error: "Pass ref or field, the label of the text box." };
  const fields = collect().filter((el) => {
    const tag = el.tagName.toLowerCase();
    return tag === "input" || tag === "textarea" || el.isContentEditable;
  });
  const match = fields.filter((el) => {
    const name = norm(nameOf(el));
    return name === needle || name.includes(needle);
  });
  if (match.length === 1) return match[0];
  if (match.length > 1) return ambiguous(match, store);
  return { error: "No text field matches that label." };
}

function setNativeValue(el, value) {
  const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
  const ctor = el.tagName === "TEXTAREA" ? view.HTMLTextAreaElement : view.HTMLInputElement;
  const setter = ctor && Object.getOwnPropertyDescriptor(ctor.prototype, "value") && Object.getOwnPropertyDescriptor(ctor.prototype, "value").set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

function pressKey(target, name) {
  const spec = keySpec(name);
  const view = window;
  const init = { key: spec.key, code: spec.code, bubbles: true, cancelable: true };
  if (typeof view.KeyboardEvent === "function") {
    target.dispatchEvent(new view.KeyboardEvent("keydown", init));
    target.dispatchEvent(new view.KeyboardEvent("keyup", init));
  }
}

function keySpec(name) {
  const key = canonicalKey(name);
  const keys = {
    Enter: { key: "Enter", code: "Enter" },
    Escape: { key: "Escape", code: "Escape" },
    Tab: { key: "Tab", code: "Tab" },
    Backspace: { key: "Backspace", code: "Backspace" },
    Space: { key: " ", code: "Space" },
    ArrowUp: { key: "ArrowUp", code: "ArrowUp" },
    ArrowDown: { key: "ArrowDown", code: "ArrowDown" },
    ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft" },
    ArrowRight: { key: "ArrowRight", code: "ArrowRight" },
  };
  return keys[key] || null;
}

function canonicalKey(name) {
  const value = String(name || "").trim().toLowerCase();
  const aliases = {
    enter: "Enter",
    return: "Enter",
    escape: "Escape",
    esc: "Escape",
    tab: "Tab",
    backspace: "Backspace",
    space: "Space",
    " ": "Space",
    arrowup: "ArrowUp",
    up: "ArrowUp",
    arrowdown: "ArrowDown",
    down: "ArrowDown",
    arrowleft: "ArrowLeft",
    left: "ArrowLeft",
    arrowright: "ArrowRight",
    right: "ArrowRight",
  };
  return aliases[value] || "";
}

function roleOf(el) {
  const role = clean(el.getAttribute("role")).toLowerCase();
  if (role) return role;
  const tag = el.tagName.toLowerCase();
  if (tag === "a") return "link";
  if (tag === "button") return "button";
  if (tag === "textarea") return "textbox";
  if (tag === "select") return "combobox";
  if (tag === "input") {
    const type = String(el.getAttribute("type") || el.type || "text").toLowerCase();
    if (type === "checkbox") return "checkbox";
    if (type === "radio") return "radio";
    if (type === "button" || type === "submit") return "button";
    return "textbox";
  }
  return tag;
}

function nameOf(el) {
  const aria = clean(el.getAttribute("aria-label"));
  if (aria) return aria.slice(0, 160);
  const tag = el.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    const type = String(el.getAttribute("type") || el.type || "").toLowerCase();
    const value = type === "password" ? "" : clean(el.value);
    return (clean(el.getAttribute("placeholder")) || clean(el.getAttribute("title")) || value || clean(el.getAttribute("name"))).slice(0, 160);
  }
  return (clean(el.innerText || el.textContent || "") || clean(el.getAttribute("title")) || clean(el.getAttribute("alt"))).slice(0, 160);
}

function disabled(el) {
  return Boolean(el.disabled || el.getAttribute("aria-disabled") === "true");
}

function connected(el) {
  return el.isConnected !== false;
}

function box(el) {
  try {
    return el.getBoundingClientRect();
  } catch {
    return null;
  }
}

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function norm(value) {
  return clean(value).toLowerCase();
}

function ceAdePick() {
  ceAdeArmPick();
  return new Promise((resolve) => {
    window.__ceAdePickResolve = resolve;
  });
}

function ceAdeArmPick() {
  if (window.__ceAdePickOn) return { status: "armed" };
  const root = document.documentElement;
  if (!root) return { status: "cancelled", error: "The page is not ready." };
  window.__ceAdePickOn = true;
  window.__ceAdePick = { status: "armed" };
  const box = document.createElement("div");
  box.id = "ce-ade-pick";
  box.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;box-sizing:border-box;border:2px solid #38bdf8;background:rgba(56,189,248,0.18);display:none;";
  const tag = document.createElement("div");
  tag.style.cssText = "position:absolute;left:0;top:0;transform:translateY(-100%);background:#0c4a6e;color:#e0f2fe;font:12px/1.4 sans-serif;padding:1px 6px;white-space:nowrap;max-width:360px;overflow:hidden;";
  box.appendChild(tag);
  root.appendChild(box);
  const previousCursor = root.style.cursor;
  root.style.cursor = "crosshair";
  const targetAt = (event) => {
    const el = document.elementFromPoint(event.clientX, event.clientY);
    if (!el || el === box || box.contains(el)) return null;
    return el;
  };
  const move = (event) => {
    if (!window.__ceAdePickOn) return;
    const el = targetAt(event);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    box.style.display = "block";
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${Math.max(rect.width, 2)}px`;
    box.style.height = `${Math.max(rect.height, 2)}px`;
    const described = ceAdeDescribe(el);
    tag.textContent = `${described.role} ${described.name}`.trim();
    window.__ceAdePick = { status: "hover", ...described };
  };
  const choose = (event) => {
    if (!window.__ceAdePickOn) return;
    const el = targetAt(event);
    if (!el) return;
    event.preventDefault();
    event.stopPropagation();
    const described = ceAdeDescribe(el);
    const result = { status: "selected", ...described };
    window.__ceAdePick = result;
    finish();
    if (window.__ceAdePickResolve) window.__ceAdePickResolve(result);
  };
  const key = (event) => {
    if (event.key === "Escape") ceAdeCancelPick();
  };
  const finish = () => {
    window.__ceAdePickOn = false;
    document.removeEventListener("mousemove", move, true);
    document.removeEventListener("click", choose, true);
    document.removeEventListener("keydown", key, true);
    root.style.cursor = previousCursor;
    box.remove();
  };
  window.__ceAdePickFinish = finish;
  document.addEventListener("mousemove", move, true);
  document.addEventListener("click", choose, true);
  document.addEventListener("keydown", key, true);
  return { status: "armed" };
}

function ceAdePickState() {
  return window.__ceAdePick || { status: "idle" };
}

function ceAdeCancelPick() {
  if (window.__ceAdePickFinish) window.__ceAdePickFinish();
  window.__ceAdePick = { status: "cancelled", cancelled: true };
  if (window.__ceAdePickResolve) window.__ceAdePickResolve(window.__ceAdePick);
  return window.__ceAdePick;
}

function ceAdeDescribe(el) {
  return {
    name: nameOf(el) || roleOf(el),
    role: roleOf(el),
    selector: selectorOf(el),
    text: clean(el.innerText || el.textContent || "").slice(0, 500),
    html: String(el.outerHTML || "").slice(0, 1500),
    url: String(location.href || ""),
    title: String(document.title || ""),
  };
}

function selectorOf(el) {
  const id = elementId(el);
  if (id) return `#${cssEscape(id)}`;
  const parts = [];
  let node = el;
  let depth = 0;
  while (node && node.tagName && node !== document.documentElement && depth < 5) {
    const nodeId = elementId(node);
    if (nodeId && node !== el) {
      parts.unshift(`#${cssEscape(nodeId)}`);
      break;
    }
    let part = node.tagName.toLowerCase();
    const parent = node.parentElement;
    if (parent && parent.children) {
      const same = [...parent.children].filter((child) => child.tagName === node.tagName);
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
    }
    parts.unshift(part);
    node = parent;
    depth += 1;
  }
  return parts.join(" > ");
}

function elementId(el) {
  const id = el.id || (el.getAttribute && el.getAttribute("id")) || "";
  return String(id).trim();
}

function cssEscape(value) {
  if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(value);
  return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}
