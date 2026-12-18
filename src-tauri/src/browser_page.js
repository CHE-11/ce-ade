// Runs inside an editor browser tab. The host appends ceAdeAct({...}) or ceAdeEval(...).
function ceAdeAct(action) {
  const store = (window.__ceAde = window.__ceAde || { refs: new Map() });
  try {
    if (!action || typeof action !== "object") return { error: "Missing action." };
    if (action.action === "read") return readPage(store, action);
    if (action.action === "click") return clickPage(store, action);
    if (action.action === "type") return typePage(store, action);
    if (action.action === "press") return pressPage(action);
    if (action.action === "scroll") return scrollPage(store, action);
    if (action.action === "hover") return hoverPage(store, action);
    if (action.action === "select") return selectPage(store, action);
    if (action.action === "inspect") return inspectPage(store, action);
    if (action.action === "console") return consolePage(action);
    if (action.action === "wait_check") return waitCheckPage(action);
    if (action.action === "back") return backPage();
    if (action.action === "forward") return forwardPage();
    return { error: "Unknown page action." };
  } catch (error) {
    return { error: error && error.message ? String(error.message) : "The page action failed." };
  }
}

function readPage(store, action) {
  store.refs = new Map();
  let root = document;
  if (action.selector) {
    const scoped = queryOne(String(action.selector));
    if (!scoped) return { error: `No element matches selector "${action.selector}".` };
    root = scoped;
  }
  const maxElements = clampNum(action.maxElements, 1, 300, 150);
  const maxText = clampNum(action.maxText, 200, 24000, 6000);
  const includeHidden = Boolean(action.includeHidden);
  const elements = assign(listedControls(root, includeHidden).slice(0, maxElements), store);
  const textRoot = root === document ? document.body : root;
  const body = textRoot ? textRoot.innerText || textRoot.textContent || "" : "";
  const cleanedText = clean(body).slice(0, maxText);
  const logs = Array.isArray(window.__ceAdeLogs) ? window.__ceAdeLogs : [];
  const net = Array.isArray(window.__ceAdeNetwork) ? window.__ceAdeNetwork : [];
  const errorLogs = logs.filter((entry) => entry && entry.level === "error");
  const failedNet = net.filter((entry) => entry && (!entry.ok || entry.status === 0 || entry.status >= 400));
  const recentErrors = [
    ...errorLogs.slice(-3).map((entry) => ({ kind: "console", text: String(entry.text || "").slice(0, 300) })),
    ...failedNet.slice(-3).map((entry) => ({ kind: "network", method: entry.method, url: entry.url, status: entry.status, error: entry.error || entry.statusText || "" })),
  ];
  const headings = listedHeadings(root);
  const docEl = document.documentElement;
  return {
    url: String(location.href || ""),
    title: String(document.title || ""),
    readyState: String(document.readyState || ""),
    viewport: {
      width: window.innerWidth || (docEl ? docEl.clientWidth : 0) || 0,
      height: window.innerHeight || (docEl ? docEl.clientHeight : 0) || 0,
      scrollX: Math.round(window.scrollX || 0),
      scrollY: Math.round(window.scrollY || 0),
      scrollWidth: docEl ? docEl.scrollWidth || 0 : 0,
      scrollHeight: docEl ? docEl.scrollHeight || 0 : 0,
    },
    consoleErrors: errorLogs.length,
    failedRequests: failedNet.length,
    ...(recentErrors.length > 0 ? { recentErrors } : {}),
    ...(isEmptySpaRoot(cleanedText) ? { emptyRoot: true } : {}),
    ...(headings.length > 0 ? { headings } : {}),
    text: cleanedText,
    elements,
  };
}

function listedHeadings(root) {
  const out = [];
  for (const el of collect(root)) {
    const tag = el.tagName.toLowerCase();
    if (tag !== "h1" && tag !== "h2" && tag !== "h3") continue;
    if (!visible(el)) continue;
    const text = clean(el.innerText || el.textContent || "");
    if (!text) continue;
    out.push({ level: Number(tag.slice(1)), text: text.slice(0, 160) });
    if (out.length >= 20) break;
  }
  return out;
}

function isEmptySpaRoot(cleanedText) {
  if (cleanedText) return false;
  for (const id of ["root", "app", "__next"]) {
    const mount = queryOne(`#${id}`);
    if (mount && (!mount.children || mount.children.length === 0)) return true;
  }
  return false;
}

function resolveTarget(store, action) {
  if (action.ref) {
    const el = store.refs.get(String(action.ref));
    if (!el || !connected(el)) return { error: "That element is gone. Read the page again." };
    return { el };
  }
  if (action.selector) {
    const el = queryOne(String(action.selector));
    if (!el) return { error: `No element matches selector "${action.selector}".` };
    return { el };
  }
  if (action.text) {
    const needle = norm(action.text);
    if (!needle) return { error: "Pass the control's text." };
    const interesting = collect().filter(interestingControl);
    const exact = interesting.filter((el) => norm(nameOf(el)) === needle);
    if (exact.length === 1) return { el: exact[0] };
    if (exact.length > 1) return ambiguous(exact, store);
    const partial = interesting.filter((el) => norm(nameOf(el)).includes(needle));
    if (partial.length === 1) return { el: partial[0] };
    if (partial.length > 1) return ambiguous(partial, store);
    const leaves = exactLeaves(needle);
    if (leaves.length === 1) return { el: leaves[0] };
    if (leaves.length > 1) return ambiguous(leaves, store);
    return { error: "No control matches that text. Read the page and use a ref or selector." };
  }
  if (Number.isFinite(action.x) && Number.isFinite(action.y)) {
    const el = document.elementFromPoint(Number(action.x), Number(action.y));
    if (!el) return { error: "Nothing is at that point." };
    return { el };
  }
  return { error: "Pass ref from read_browser, selector, the control's text, or x and y." };
}

function clickPage(store, action) {
  const found = resolveTarget(store, action);
  if (found.error) return found;
  return activate(found.el, {
    rightClick: Boolean(action.rightClick),
    doubleClick: Boolean(action.doubleClick),
    modifiers: Array.isArray(action.modifiers) ? action.modifiers : [],
    point: Number.isFinite(action.x) && Number.isFinite(action.y) ? { x: Number(action.x), y: Number(action.y) } : null,
  });
}

function hoverPage(store, action) {
  const found = resolveTarget(store, action);
  if (found.error) return found;
  const el = found.el;
  try {
    el.scrollIntoView({ block: "center", inline: "nearest" });
  } catch {
    /* The page can ignore scrolling. */
  }
  const rect = box(el);
  const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
  const x = rect ? rect.left + rect.width / 2 : 0;
  const y = rect ? rect.top + rect.height / 2 : 0;
  const common = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view };
  const pointer = { ...common, pointerId: 1, pointerType: "mouse", isPrimary: true };
  dispatch(el, view, "pointerover", pointer, true);
  dispatch(el, view, "pointerenter", pointer, true);
  dispatch(el, view, "mouseover", common, false);
  dispatch(el, view, "mouseenter", common, false);
  dispatch(el, view, "pointermove", pointer, true);
  dispatch(el, view, "mousemove", common, false);
  return { hovered: true, name: nameOf(el) || roleOf(el), selector: selectorOf(el) };
}

function selectPage(store, action) {
  const el = selectFor(store, action);
  if (el.error) return el;
  if (disabled(el)) return { error: "That select control is disabled." };
  const options = [...(el.options || el.querySelectorAll("option") || [])];
  if (options.length === 0) return { error: "That select element has no options." };
  const wantValue = action.value != null ? String(action.value) : null;
  const wantLabel = action.label != null ? norm(action.label) : action.text != null ? norm(action.text) : null;
  let picked = null;
  if (wantValue != null) {
    picked = options.find((opt) => String(opt.value) === wantValue) || null;
  }
  if (!picked && wantLabel != null) {
    picked =
      options.find((opt) => norm(opt.label || opt.textContent || "") === wantLabel) ||
      options.find((opt) => norm(opt.label || opt.textContent || "").includes(wantLabel)) ||
      null;
  }
  if (!picked) return { error: "No option matches that value or label." };
  el.focus();
  const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
  const setter =
    view.HTMLSelectElement &&
    Object.getOwnPropertyDescriptor(view.HTMLSelectElement.prototype, "value") &&
    Object.getOwnPropertyDescriptor(view.HTMLSelectElement.prototype, "value").set;
  if (setter) setter.call(el, picked.value);
  else el.value = picked.value;
  picked.selected = true;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return {
    selected: true,
    name: nameOf(el),
    value: String(el.value || picked.value || ""),
    label: clean(picked.label || picked.textContent || ""),
  };
}

function typePage(store, action) {
  const text = action.text == null ? null : String(action.text);
  if (text == null) return { error: "Pass text to type." };
  const el = fieldFor(store, action);
  if (el.error) return el;
  if (disabled(el)) return { error: "That field is disabled." };
  el.focus();
  const clear = action.clear !== false;
  const tag = el.tagName.toLowerCase();
  if (el.isContentEditable) {
    el.textContent = clear ? text : `${el.textContent || ""}${text}`;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
  } else if (tag === "input" || tag === "textarea") {
    const nextValue = clear ? text : `${el.value || ""}${text}`;
    setNativeValue(el, nextValue);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else {
    return { error: "That element does not accept text." };
  }
  if (action.submit) pressKey(el, "Enter");
  return { typed: true, name: nameOf(el) };
}

function pressPage(action) {
  const raw = String(action.press || "").trim();
  const parsed = parseKeyCombo(raw);
  if (!parsed) return { error: "Pass a key such as Enter, Escape, Tab, Ctrl+A, or ArrowDown." };
  const target = document.activeElement || document.body || document.documentElement;
  if (!target) return { error: "The page has no focused element." };
  pressKeyCombo(target, parsed);
  return { pressed: parsed.label };
}

function scrollPage(store, action) {
  const direction = String(action.direction || "down").toLowerCase();
  let container = null;
  if (action.ref) {
    container = store.refs.get(String(action.ref));
    if (!container || !connected(container)) return { error: "That element is gone. Read the page again." };
  } else if (action.selector) {
    container = queryOne(String(action.selector));
    if (!container) return { error: `No element matches selector "${action.selector}".` };
  }
  let top = 0;
  let left = 0;
  const amount = clampNum(action.amount, 40, 4000, 640);
  if (direction === "up") top = -amount;
  else if (direction === "down") top = amount;
  else if (direction === "left") left = -amount;
  else if (direction === "right") left = amount;
  else if (direction === "top") {
    if (container) container.scrollTop = 0;
    else window.scrollTo(0, 0);
    return { scrolled: "top" };
  } else if (direction === "bottom") {
    if (container) container.scrollTop = container.scrollHeight || 0;
    else {
      const h = document.documentElement ? document.documentElement.scrollHeight : 0;
      window.scrollTo(0, h);
    }
    return { scrolled: "bottom" };
  } else {
    return { error: "Pass direction up, down, left, right, top, or bottom." };
  }
  if (container && typeof container.scrollBy === "function") {
    container.scrollBy({ top, left, behavior: "instant" });
  } else if (container) {
    container.scrollTop = (container.scrollTop || 0) + top;
    container.scrollLeft = (container.scrollLeft || 0) + left;
  } else {
    window.scrollBy({ top, left, behavior: "instant" });
  }
  return { scrolled: direction, amount };
}

function consolePage(action) {
  const rawLogs = Array.isArray(window.__ceAdeLogs) ? window.__ceAdeLogs : [];
  const rawNet = Array.isArray(window.__ceAdeNetwork) ? window.__ceAdeNetwork : [];
  const onlyErrors = Boolean(action.onlyErrors);
  const level = action.level ? String(action.level).trim().toLowerCase() : "";
  const logs = level
    ? rawLogs.filter((entry) => entry && entry.level === level)
    : onlyErrors
      ? rawLogs.filter((entry) => entry && (entry.level === "error" || entry.level === "warn"))
      : rawLogs.slice();
  const includeNetwork = action.includeNetwork !== false;
  const network = !includeNetwork
    ? []
    : onlyErrors
      ? rawNet.filter((entry) => entry && (!entry.ok || entry.status === 0 || entry.status >= 400))
      : rawNet.slice();
  const summary = {
    errors: rawLogs.filter((entry) => entry && entry.level === "error").length,
    warnings: rawLogs.filter((entry) => entry && entry.level === "warn").length,
    totalLogs: rawLogs.length,
    failedRequests: rawNet.filter((entry) => entry && (!entry.ok || entry.status === 0 || entry.status >= 400)).length,
    totalRequests: rawNet.length,
  };
  if (action.clear) {
    window.__ceAdeLogs = [];
    window.__ceAdeNetwork = [];
  }
  return {
    url: String(location.href || ""),
    summary,
    logs,
    network,
  };
}

function inspectPage(store, action) {
  const found = resolveTarget(store, action);
  if (found.error) return found;
  const el = found.el;
  return inspectElement(el);
}

function inspectElement(el) {
  const rect = box(el);
  let styles = null;
  try {
    const cs = getComputedStyle(el);
    styles = {
      display: cs.display,
      visibility: cs.visibility,
      opacity: cs.opacity,
      position: cs.position,
      overflow: cs.overflow,
      color: cs.color,
      backgroundColor: cs.backgroundColor,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      zIndex: cs.zIndex,
      pointerEvents: cs.pointerEvents,
    };
  } catch {
    styles = null;
  }
  const attributes = {};
  for (const attr of ["id", "class", "type", "name", "href", "src", "role", "placeholder", "data-testid", "aria-label", "aria-expanded", "aria-selected", "aria-invalid", "aria-checked"]) {
    const val = el.getAttribute && el.getAttribute(attr);
    if (val != null && val !== "") attributes[attr] = String(val).slice(0, 240);
  }
  return {
    tag: el.tagName.toLowerCase(),
    role: roleOf(el),
    name: nameOf(el),
    selector: selectorOf(el),
    visible: visible(el),
    inView: inView(el),
    disabled: disabled(el),
    ...(rect ? {
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    } : {}),
    overflow: {
      horizontal: Boolean(el.scrollWidth && el.clientWidth && el.scrollWidth > el.clientWidth + 1),
      vertical: Boolean(el.scrollHeight && el.clientHeight && el.scrollHeight > el.clientHeight + 1),
    },
    attributes,
    ...(styles ? { styles } : {}),
    text: clean(el.innerText || el.textContent || "").slice(0, 1000),
    html: String(el.outerHTML || "").slice(0, 2000),
  };
}

function waitCheckPage(action) {
  const urlNeedle = action.urlContains ? String(action.urlContains) : "";
  if (urlNeedle && !String(location.href || "").includes(urlNeedle)) {
    return { ready: false };
  }
  if (action.readyState) {
    const want = String(action.readyState);
    const cur = String(document.readyState || "");
    if (want === "complete" && cur !== "complete") return { ready: false };
    if (want === "interactive" && cur === "loading") return { ready: false };
  }
  if (action.selector) {
    const el = queryOne(String(action.selector));
    if (!el || !visible(el)) return { ready: false };
  }
  if (action.selectorGone) {
    const el = queryOne(String(action.selectorGone));
    if (el && visible(el)) return { ready: false };
  }
  if (action.text) {
    const needle = norm(action.text);
    const body = document.body ? document.body.innerText || document.body.textContent || "" : "";
    if (!norm(body).includes(needle)) return { ready: false };
  }
  if (action.textGone) {
    const needle = norm(action.textGone);
    const body = document.body ? document.body.innerText || document.body.textContent || "" : "";
    if (norm(body).includes(needle)) return { ready: false };
  }
  return {
    ready: true,
    url: String(location.href || ""),
    title: String(document.title || ""),
    readyState: String(document.readyState || ""),
  };
}

function backPage() {
  history.back();
  return { navigated: "back" };
}

function forwardPage() {
  history.forward();
  return { navigated: "forward" };
}

function queryOne(selector) {
  try {
    if (typeof document.querySelector === "function") {
      const direct = document.querySelector(selector);
      if (direct) return direct;
    }
    for (const el of collect()) {
      if (el.shadowRoot && typeof el.shadowRoot.querySelector === "function") {
        const hit = el.shadowRoot.querySelector(selector);
        if (hit) return hit;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function listedControls(root, includeHidden) {
  const controls = collect(root).filter((el) => interestingControl(el) && (includeHidden || visible(el)));
  const view = controls.filter(inView);
  const rest = controls.filter((el) => !inView(el));
  return [...view, ...rest];
}

function collect(root) {
  const out = [];
  let seen = 0;
  const visit = (node) => {
    if (!node || !node.querySelectorAll || seen > 5000) return;
    let nodes = [];
    try {
      nodes = node.querySelectorAll("*");
    } catch {
      return;
    }
    for (const el of nodes) {
      seen += 1;
      if (seen > 5000) return;
      out.push(el);
      if (el.shadowRoot) visit(el.shadowRoot);
      if (el.tagName === "IFRAME" && el.contentDocument) visit(el.contentDocument);
    }
  };
  visit(root || document);
  return out;
}

function interestingControl(el) {
  const tag = el.tagName.toLowerCase();
  if (tag === "a" || tag === "button" || tag === "input" || tag === "textarea" || tag === "select" || tag === "summary" || tag === "label") {
    return true;
  }
  const role = String(el.getAttribute("role") || "").toLowerCase();
  if (/^(button|link|tab|menuitem|checkbox|radio|switch|textbox|searchbox|combobox|option|slider)$/.test(role)) return true;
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
  return { error: `More than one control matches that text: ${list}. Click a ref or selector.` };
}

function assign(elements, store) {
  return elements.map((el) => {
    const ref = `e${store.refs.size + 1}`;
    store.refs.set(ref, el);
    const tag = el.tagName.toLowerCase();
    const rect = box(el);
    const entry = {
      ref,
      role: roleOf(el),
      tag,
      name: nameOf(el),
      disabled: disabled(el),
      inView: inView(el),
      selector: selectorOf(el),
    };
    if (rect) {
      entry.rect = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    }
    if (tag === "input" || tag === "textarea" || tag === "select") {
      const type = String(el.getAttribute("type") || el.type || "").toLowerCase();
      if (type === "checkbox" || type === "radio") {
        entry.checked = Boolean(el.checked);
      } else if (type !== "password" && el.value != null && String(el.value) !== "") {
        entry.value = String(el.value).slice(0, 160);
      }
    } else if (el.getAttribute("aria-checked") != null) {
      entry.checked = el.getAttribute("aria-checked") === "true";
    }
    for (const [attr, key] of [["aria-expanded", "expanded"], ["aria-selected", "selected"], ["aria-invalid", "invalid"]]) {
      const val = el.getAttribute(attr);
      if (val === "true" || val === "false") entry[key] = val === "true";
    }
    if (el.required) entry.required = true;
    if (tag === "a") {
      const href = el.getAttribute("href");
      if (href) entry.href = String(href).slice(0, 200);
    }
    return entry;
  });
}

function activate(el, opts) {
  opts = opts || {};
  if (disabled(el)) return { error: "That control is disabled." };
  try {
    el.scrollIntoView({ block: "center", inline: "nearest" });
  } catch {
    /* The page can ignore scrolling. */
  }
  const rect = box(el);
  const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
  const x = opts.point ? opts.point.x : rect ? rect.left + rect.width / 2 : 0;
  const y = opts.point ? opts.point.y : rect ? rect.top + rect.height / 2 : 0;
  const modSet = new Set((opts.modifiers || []).map((m) => String(m).toLowerCase()));
  const button = opts.rightClick ? 2 : 0;
  const common = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    button,
    ctrlKey: modSet.has("ctrl") || modSet.has("control"),
    shiftKey: modSet.has("shift"),
    altKey: modSet.has("alt"),
    metaKey: modSet.has("meta") || modSet.has("cmd"),
    view,
  };
  const pointer = { ...common, pointerId: 1, pointerType: "mouse", isPrimary: true };
  if (opts.rightClick) {
    dispatch(el, view, "pointerdown", pointer, true);
    dispatch(el, view, "mousedown", common, false);
    dispatch(el, view, "pointerup", pointer, true);
    dispatch(el, view, "mouseup", common, false);
    dispatch(el, view, "contextmenu", common, false);
    return { clicked: true, rightClick: true, name: nameOf(el) || roleOf(el), selector: selectorOf(el) };
  }
  const fireClick = () => {
    dispatch(el, view, "pointerdown", pointer, true);
    dispatch(el, view, "mousedown", common, false);
    dispatch(el, view, "pointerup", pointer, true);
    dispatch(el, view, "mouseup", common, false);
    dispatch(el, view, "click", common, false);
  };
  fireClick();
  if (opts.doubleClick) {
    fireClick();
    dispatch(el, view, "dblclick", common, false);
  }
  return {
    clicked: true,
    doubleClick: Boolean(opts.doubleClick),
    name: nameOf(el) || roleOf(el),
    selector: selectorOf(el),
  };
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
  if (action.selector) {
    const el = queryOne(String(action.selector));
    if (!el) return { error: `No element matches selector "${action.selector}".` };
    return el;
  }
  const needle = norm(action.field || "");
  if (!needle) return { error: "Pass ref, selector, or field, the label of the text box." };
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

function selectFor(store, action) {
  if (action.ref) {
    const el = store.refs.get(String(action.ref));
    if (!el || !connected(el)) return { error: "That element is gone. Read the page again." };
    return el;
  }
  if (action.selector) {
    const el = queryOne(String(action.selector));
    if (!el) return { error: `No element matches selector "${action.selector}".` };
    return el;
  }
  const needle = norm(action.field || "");
  const selects = collect().filter((el) => el.tagName.toLowerCase() === "select");
  if (!needle) {
    if (selects.length === 1) return selects[0];
    return { error: "Pass ref, selector, or field for the select control." };
  }
  const match = selects.filter((el) => {
    const name = norm(nameOf(el));
    return name === needle || name.includes(needle);
  });
  if (match.length === 1) return match[0];
  if (match.length > 1) return ambiguous(match, store);
  return { error: "No select control matches that label." };
}

function setNativeValue(el, value) {
  const view = (el.ownerDocument && el.ownerDocument.defaultView) || window;
  const ctor = el.tagName === "TEXTAREA" ? view.HTMLTextAreaElement : view.HTMLInputElement;
  const setter = ctor && Object.getOwnPropertyDescriptor(ctor.prototype, "value") && Object.getOwnPropertyDescriptor(ctor.prototype, "value").set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

function pressKey(target, name) {
  const parsed = parseKeyCombo(name);
  if (parsed) pressKeyCombo(target, parsed);
}

function pressKeyCombo(target, combo) {
  const view = window;
  const init = {
    key: combo.key,
    code: combo.code,
    ctrlKey: combo.ctrlKey,
    shiftKey: combo.shiftKey,
    altKey: combo.altKey,
    metaKey: combo.metaKey,
    bubbles: true,
    cancelable: true,
  };
  if (typeof view.KeyboardEvent === "function") {
    const kd = new view.KeyboardEvent("keydown", init);
    const notCancelled = target.dispatchEvent(kd);
    if (notCancelled && combo.key === "Enter" && target.form) {
      if (typeof target.form.requestSubmit === "function") target.form.requestSubmit();
      else if (typeof target.form.submit === "function") target.form.submit();
    }
    target.dispatchEvent(new view.KeyboardEvent("keyup", init));
  }
}

function parseKeyCombo(raw) {
  const parts = String(raw || "")
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  let ctrlKey = false;
  let shiftKey = false;
  let altKey = false;
  let metaKey = false;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const mod = parts[i].toLowerCase();
    if (mod === "ctrl" || mod === "control") ctrlKey = true;
    else if (mod === "shift") shiftKey = true;
    else if (mod === "alt") altKey = true;
    else if (mod === "meta" || mod === "cmd" || mod === "command" || mod === "win") metaKey = true;
    else return null;
  }
  const spec = keySpec(parts[parts.length - 1]);
  if (!spec) return null;
  return { ...spec, ctrlKey, shiftKey, altKey, metaKey, label: parts.join("+") };
}

function keySpec(name) {
  const key = canonicalKey(name);
  const keys = {
    Enter: { key: "Enter", code: "Enter" },
    Escape: { key: "Escape", code: "Escape" },
    Tab: { key: "Tab", code: "Tab" },
    Backspace: { key: "Backspace", code: "Backspace" },
    Delete: { key: "Delete", code: "Delete" },
    Insert: { key: "Insert", code: "Insert" },
    Home: { key: "Home", code: "Home" },
    End: { key: "End", code: "End" },
    PageUp: { key: "PageUp", code: "PageUp" },
    PageDown: { key: "PageDown", code: "PageDown" },
    Space: { key: " ", code: "Space" },
    ArrowUp: { key: "ArrowUp", code: "ArrowUp" },
    ArrowDown: { key: "ArrowDown", code: "ArrowDown" },
    ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft" },
    ArrowRight: { key: "ArrowRight", code: "ArrowRight" },
  };
  if (keys[key]) return keys[key];
  const fMatch = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(String(name || "").trim());
  if (fMatch) {
    const label = `F${fMatch[1]}`;
    return { key: label, code: label };
  }
  const single = String(name || "");
  if (single.length === 1) {
    const code = /^[a-z]$/i.test(single)
      ? `Key${single.toUpperCase()}`
      : /^[0-9]$/.test(single)
        ? `Digit${single}`
        : "";
    return { key: single, code };
  }
  return null;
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
    delete: "Delete",
    del: "Delete",
    insert: "Insert",
    ins: "Insert",
    home: "Home",
    end: "End",
    pageup: "PageUp",
    pgup: "PageUp",
    pagedown: "PageDown",
    pgdn: "PageDown",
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

function clampNum(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function norm(value) {
  return clean(value).toLowerCase();
}

function ceAdeEval(id, expression) {
  const box = (window.__ceAdeEvals = window.__ceAdeEvals || {});
  try {
    const fn = new Function(`"use strict"; return (\n${expression}\n);`);
    const outcome = fn();
    if (outcome && typeof outcome.then === "function") {
      box[id] = { status: "pending" };
      outcome.then(
        (resolved) => {
          box[id] = { status: "done", value: serializeEvalValue(resolved) };
        },
        (err) => {
          box[id] = { status: "error", error: err && err.message ? String(err.message) : String(err) };
        },
      );
      return box[id];
    }
    const result = { status: "done", value: serializeEvalValue(outcome) };
    box[id] = result;
    return result;
  } catch (error) {
    const result = {
      status: "error",
      error: error && error.message ? String(error.message) : String(error),
    };
    box[id] = result;
    return result;
  }
}

function ceAdeEvalState(id) {
  const box = window.__ceAdeEvals || {};
  return box[id] || { status: "error", error: "Evaluation state was lost." };
}

function serializeEvalValue(value) {
  if (value === undefined) return null;
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return value.slice(0, 32000);
  const seen = new WeakSet();
  try {
    const raw = JSON.stringify(value, (_k, val) => {
      if (typeof val === "bigint") return `${val}n`;
      if (typeof val === "function") return `[Function ${val.name || "anonymous"}]`;
      if (val instanceof Error) return { name: val.name, message: val.message, stack: val.stack };
      if (typeof HTMLElement !== "undefined" && val instanceof HTMLElement) {
        return `<${val.tagName.toLowerCase()} ${selectorOf(val)}>`;
      }
      if (val && typeof val === "object") {
        if (seen.has(val)) return "[Circular]";
        seen.add(val);
      }
      return val;
    });
    if (raw && raw.length > 32000) return `${raw.slice(0, 32000)}… (truncated)`;
    return raw ? JSON.parse(raw) : null;
  } catch {
    return String(value).slice(0, 32000);
  }
}

function ceAdePick(allowCrop = true) {
  ceAdeArmPick(allowCrop);
  return new Promise((resolve) => {
    window.__ceAdePickResolve = resolve;
  });
}

function ceAdeArmPick(allowCrop = true) {
  if (window.__ceAdePickOn) return { status: "armed" };
  const root = document.documentElement;
  if (!root) return { status: "cancelled", error: "The page is not ready." };
  window.__ceAdePickOn = true;
  window.__ceAdePick = { status: "armed" };
  const overlay = document.createElement("div");
  overlay.id = "ce-ade-pick";
  overlay.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;box-sizing:border-box;border:2px solid #38bdf8;background:rgba(56,189,248,0.18);display:none;";
  const tag = document.createElement("div");
  tag.id = "ce-ade-pick-label";
  tag.style.cssText = "position:fixed;background:#0c4a6e;color:#e0f2fe;font:12px/1.4 sans-serif;padding:2px 6px;white-space:nowrap;max-width:min(360px,95vw);overflow:hidden;";
  overlay.appendChild(tag);
  root.appendChild(overlay);
  const previousCursor = root.style.cursor;
  root.style.cursor = "crosshair";
  const targetAt = (event) => {
    const el = document.elementFromPoint(event.clientX, event.clientY);
    if (!el || el === overlay || overlay.contains(el)) return null;
    return el;
  };
  let anchor = null;
  const down = (event) => {
    if (event.button !== 0 || anchor) return;
    const el = targetAt(event);
    if (!el) return;
    event.preventDefault();
    event.stopPropagation();
    anchor = { el, x: event.clientX, y: event.clientY, id: event.pointerId };
    root.setPointerCapture(event.pointerId);
  };
  const area = (event) => {
    if (!anchor || !allowCrop) return;
    const x = Math.max(0, Math.min(window.innerWidth, event.clientX));
    const y = Math.max(0, Math.min(window.innerHeight, event.clientY));
    const width = Math.abs(x - anchor.x);
    const height = Math.abs(y - anchor.y);
    if (width < 4 || height < 4) return;
    return { x: Math.min(x, anchor.x), y: Math.min(y, anchor.y), width, height };
  };
  const move = (event) => {
    if (!window.__ceAdePickOn) return;
    const el = anchor?.el ?? targetAt(event);
    if (!el) return;
    const crop = area(event);
    const rect = crop ?? el.getBoundingClientRect();
    overlay.style.display = "block";
    overlay.style.left = `${rect.x}px`;
    overlay.style.top = `${rect.y}px`;
    overlay.style.width = `${Math.max(rect.width, 2)}px`;
    overlay.style.height = `${Math.max(rect.height, 2)}px`;
    overlay.style.boxShadow = crop ? "0 0 0 100vmax rgba(0,0,0,.32)" : "none";
    overlay.style.background = crop ? "transparent" : "rgba(56,189,248,.18)";
    const role = roleOf(el);
    tag.textContent = crop
      ? `${crop.width} × ${crop.height} · Release to crop · Esc cancels`
      : `${role} ${selectorOf(el)}${allowCrop ? " · Click or drag" : ""}`;
    tag.style.left = Math.max(0, Math.min(rect.x, window.innerWidth - tag.offsetWidth)) + "px";
    tag.style.top = Math.max(0, Math.min(window.innerHeight - 24, rect.y >= 24 ? rect.y - 24 : rect.y + 3)) + "px";
    window.__ceAdePick = { status: "hover", role, crop };
  };
  const choose = (event) => {
    if (!window.__ceAdePickOn) return;
    const el = anchor?.el ?? targetAt(event);
    if (!el) return;
    event.preventDefault();
    event.stopPropagation();
    const described = ceAdeDescribe(el);
    const { rect, styles } = inspectElement(el);
    const tree = [];
    for (let node = el; node && tree.length < 10; node = node.parentElement) {
      tree.push(node.tagName.toLowerCase() + (node.id ? "#" + node.id.slice(0, 100) : ""));
    }
    const result = {
      status: "selected", ...described, rect, styles, tree, crop: area(event),
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
    if (el.matches("input, textarea, select, [contenteditable]")) {
      result.name = el.getAttribute("aria-label") || result.role;
    }
    // Avoid copying raw markup containing form values, hidden fields or tokens.
    result.text = "";
    result.html = "";
    window.__ceAdePick = result;
    finish();
    if (window.__ceAdePickResolve) window.__ceAdePickResolve(result);
  };
  const cancel = () => ceAdeCancelPick();
  const key = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };
  const finish = () => {
    window.__ceAdePickOn = false;
    document.removeEventListener("pointerdown", down, true);
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointercancel", cancel, true);
    if (anchor && root.hasPointerCapture(anchor.id)) root.releasePointerCapture(anchor.id);
    anchor = null;
    document.removeEventListener("click", choose, true);
    document.removeEventListener("keydown", key, true);
    root.style.cursor = previousCursor;
    overlay.remove();
  };
  window.__ceAdePickFinish = finish;
  document.addEventListener("pointerdown", down, true);
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointercancel", cancel, true);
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
  const testId = el.getAttribute && el.getAttribute("data-testid");
  if (testId && String(testId).trim()) {
    return `[data-testid="${String(testId).trim().replace(/"/g, '\\"')}"]`;
  }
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
