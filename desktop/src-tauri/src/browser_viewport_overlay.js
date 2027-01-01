// Executed in the page on layout changes and before the next document loads.
(options => {
  if (window !== window.top) return;
  const key = Symbol.for("ce-ade.viewport");
  const signature = JSON.stringify(options);
  const previous = window[key];
  if (previous?.signature === signature) return;
  const modeChanged = !!previous?.installed !== !!options?.installed;
  function notifyLayout() {
    if (modeChanged) window.dispatchEvent(new Event("ce-ade-display-mode"));
    window.dispatchEvent(new Event("resize"));
    requestAnimationFrame(() => {
      if (window[key]?.signature === signature || (!options && !window[key]))
        window.dispatchEvent(new Event("resize"));
    });
  }
  previous?.abort();
  delete window[key];
  if (!options) {
    if (modeChanged) notifyLayout();
    return;
  }
  const controller = new AbortController();
  controller.signature = signature;
  controller.installed = options.installed;
  window[key] = controller;
  const { signal } = controller;
  const { installed, keyboard, style, homeBar, landscape, top } = options;
  // WebView2 can acknowledge standalone while CSS still uses browser mode.
  // Let the engine evaluate every other condition, including lists and negation.
  if (installed) {
    const rewrite = query => query.replace(/\(\s*display-mode\s*:\s*([\w-]+)\s*\)/gi,
      (_, mode) => mode.toLowerCase() === "standalone" ? "(min-width: 0px)" : "(max-width: 0px)");
    const nativeMatch = window.matchMedia.bind(window);
    const proto = MediaQueryList.prototype;
    const matches = Object.getOwnPropertyDescriptor(proto, "matches");
    if (matches?.configurable && matches.get) {
      // Also covers MediaQueryLists retained by the app before the toggle.
      const get = function () {
        const media = this.media;
        const forced = rewrite(media);
        return matches.get.call(forced === media ? this : nativeMatch(forced));
      };
      Object.defineProperty(proto, "matches", { ...matches, get });
      signal.addEventListener("abort", () => {
        if (Object.getOwnPropertyDescriptor(proto, "matches")?.get === get)
          Object.defineProperty(proto, "matches", matches);
      });
    }

    const changed = new Map();
    function force(media) {
      if (!media) return;
      const original = media.mediaText;
      const next = rewrite(original);
      if (next === original) return;
      media.mediaText = next;
      changed.set(media, { original, forced: media.mediaText });
    }
    function scan(sheet, seen = new Set()) {
      if (!sheet || seen.has(sheet)) return;
      seen.add(sheet);
      try {
        force(sheet.media);
        for (const rule of sheet.cssRules || []) {
          if (rule.styleSheet) scan(rule.styleSheet, seen);
          if (rule.media || rule.cssRules) scan(rule, seen);
        }
      } catch { /* Cross-origin or read-only stylesheet. */ }
    }
    const pending = new Set();
    function schedule(root) {
      if (!pending.size) queueMicrotask(() => {
        if (!signal.aborted) for (const target of pending) refresh(target);
        pending.clear();
      });
      pending.add(root);
    }
    function refresh(root) {
      const seen = new Set();
      for (const sheet of root.styleSheets) scan(sheet, seen);
      for (const sheet of root.adoptedStyleSheets || []) scan(sheet, seen);
    }
    function discover(node) {
      if (node.shadowRoot) watch(node.shadowRoot);
      for (const child of node.querySelectorAll("*")) {
        if (child.shadowRoot) watch(child.shadowRoot);
      }
    }
    const watched = new WeakSet();
    const observer = new MutationObserver(records => {
      for (const record of records) {
        const root = record.target.getRootNode();
        if (!watched.has(root)) continue;
        if (record.target.nodeName === "STYLE" || record.target.parentNode?.nodeName === "STYLE")
          schedule(root);
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches("style,link") || node.querySelector("style,link")) schedule(root);
          discover(node);
        }
      }
    });
    function watch(root) {
      if (watched.has(root)) return;
      watched.add(root);
      observer.observe(root, { subtree:true, childList:true, characterData:true });
      root.addEventListener("load", event => {
        if (event.target.nodeName === "LINK") schedule(root);
      }, {capture:true, signal});
      refresh(root);
      discover(root);
    }
    // Mutations through CSSOM don't produce DOM mutation records.
    function hook(target, name, after) {
      const desc = Object.getOwnPropertyDescriptor(target, name);
      if (!desc?.configurable || !desc.value) return;
      const value = function (...args) {
        const result = desc.value.apply(this, args);
        if (!signal.aborted) after(this, result);
        return result;
      };
      Object.defineProperty(target, name, { ...desc, value });
      signal.addEventListener("abort", () => {
        if (target[name] === value) Object.defineProperty(target, name, desc);
      });
    }
    hook(Element.prototype, "attachShadow", (_, root) => {
      if (root.mode === "open") watch(root);
    });
    hook(CSSStyleSheet.prototype, "insertRule", (sheet, index) => scan(sheet.cssRules[index]));
    hook(CSSStyleSheet.prototype, "replaceSync", sheet => scan(sheet));
    hook(CSSStyleSheet.prototype, "replace", (sheet, promise) => {
      promise.then(() => { if (!signal.aborted) scan(sheet); }, () => {});
    });
    watch(document);
    signal.addEventListener("abort", () => {
      observer.disconnect();
      for (const [media, { original, forced }] of changed) {
        try {
          if (media.mediaText === forced) media.mediaText = original;
        } catch { /* Sheet removed by the page. */ }
      }
      changed.clear();
    });
  }
  const original = Object.getOwnPropertyDescriptor(Navigator.prototype, "standalone");
  if (installed && options.platform !== "android" && (!original || original.configurable)) {
    Object.defineProperty(Navigator.prototype, "standalone", {configurable:true, get: () => true});
    signal.addEventListener("abort", () => {
      if (original) Object.defineProperty(Navigator.prototype, "standalone", original);
      else delete Navigator.prototype.standalone;
    });
  }
  function mount() {
    function decorate(id, css, content = "") {
      const node = document.createElement("div");
      node.id = "ce-ade-" + id;
      node.setAttribute("aria-hidden", "true");
      node.style.cssText = "all:initial;position:fixed;pointer-events:none;user-select:none;z-index:2147483646;background:black;" + css;
      node.textContent = content;
      document.documentElement.appendChild(node);
      signal.addEventListener("abort", () => node.remove());
    }
    if (installed && top && !landscape) {
      const status = "top:0;background:transparent;font:600 12px/" + Math.min(42,top) + "px system-ui;mix-blend-mode:difference;color:white;";
      decorate("clock", status + "left:7%", "9:41");
      const icons = "top:" + (Math.min(42,top)-12)/2 + "px;background:transparent;mix-blend-mode:difference;";
      decorate("signal", icons + "right:calc(7% + 44px);width:16px;height:12px;background:white;clip-path:polygon(0 75%,18% 75%,18% 100%,27% 100%,27% 50%,45% 50%,45% 100%,54% 100%,54% 25%,72% 25%,72% 100%,81% 100%,81% 0,100% 0,100% 100%,0 100%)");
      decorate("wifi", icons + "right:calc(7% + 25px);width:16px;height:12px;background:radial-gradient(circle at 50% 100%,white 2px,transparent 2px 4px,white 4px 6px,transparent 6px 8px,white 8px 10px,transparent 10px);clip-path:polygon(0 0,100% 0,50% 100%)");
      decorate("battery", icons + "right:7%;width:18px;height:8px;border:1px solid white;border-radius:3px;padding:1px;background:white content-box;box-shadow:5px 0 0 -4px white");
    }
    if (style !== "none") {
      const [w,h,gap] = style === "punch" ? [15,15,8] : style === "notch" ? [158,31,0] : [124,36,installed ? 11 : 6];
      const pos = landscape ? "top:50%;transform:translateY(-50%);left:" : "left:50%;transform:translateX(-50%);top:";
      const radius = style !== "notch" ? "40px" : landscape ? "0 18px 18px 0" : "0 0 18px 18px";
      decorate("cutout", pos + gap + "px;width:" + (landscape?h:w) + "px;height:" + (landscape?w:h) + "px;border-radius:" + radius);
    }
    if (homeBar) decorate("home", "bottom:7px;left:50%;transform:translateX(-50%);width:min(36vw,150px);height:5px;border-radius:5px;background:white;mix-blend-mode:difference;z-index:2147483647");
    if (keyboard) mountKeyboard();
    if (modeChanged || installed) notifyLayout();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, {once:true,signal});
  else mount();

  function mountKeyboard() {
  const state = {};
  let restoreHeight;
  state.Keyboard = !!keyboard;
  if (state.Keyboard && !state.keypad) state.keypad = (function () {
    var ALPHA = [
      ["q","w","e","r","t","y","u","i","o","p"],
      ["a","s","d","f","g","h","j","k","l"],
      ["shift","z","x","c","v","b","n","m","back"],
      ["123","space","return"]
    ];
    var NUMBER = [
      ["1","2","3","4","5","6","7","8","9","0"],
      ["-","/",":",";","(",")","$","&","@","\""],
      ["#+=",".",",","?","!","'","back"],
      ["ABC","space","return"]
    ];
    var SYMBOL = [
      ["[","]","{","}","#","%","^","*","+","="],
      ["_","\\","|","~","<",">","€","£","¥","•"],
      ["123",".",",","?","!","'","back"],
      ["ABC","space","return"]
    ];
    var PAD = [["1","2","3"],["4","5","6"],["7","8","9"],["return",".","0","back"]];
    var TEL = [["1","2","3"],["4","5","6"],["7","8","9"],["*","0","#"],["back","space","return"]];
    var layout = "alpha";
    var shift = false;
    var caps = false;
    var field = null;
    var hold = 0;
    var repeat = 0;
    var savedPad = null;
    var savedBodyPad = null;
    var savedBodyTransform = null;
    if (state.VvOpen == null) {
      state.VvOpen = false;
      state.VvInset = 0;
    }
    if (!state.VvPatched && window.VisualViewport) {
      state.VvPatched = true;
      var vvProto = window.VisualViewport.prototype;
      function patchVv(name, compute) {
        var desc = Object.getOwnPropertyDescriptor(vvProto, name);
        if (!desc || !desc.get) return;
        var nativeGet = desc.get;
        restoreHeight = () => Object.defineProperty(vvProto, name, desc);
        Object.defineProperty(vvProto, name, {
          configurable: true,
          get: function () {
            var real = nativeGet.call(this);
            if (!state.VvOpen) return real;
            return compute(real);
          }
        });
      }
      patchVv("height", function () { return Math.max(0, window.innerHeight - state.VvInset); });
    }
    var root;
    if (!root) {
      root = document.createElement("div");
      root.id = "ce-ios-keyboard";
      root.setAttribute("aria-hidden", "true");
      (document.documentElement || document.body).appendChild(root);
    }
    root.style.display = "none";
    function palette() {
      var dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      return dark
        ? { bg: "#2c2c2e", key: "#636366", special: "#48484a", text: "#fff", line: "rgba(255,255,255,.12)", pill: "rgba(255,255,255,.08)", ret: "#0a84ff" }
        : { bg: "#d1d4db", key: "#fcfcfd", special: "#adb3bd", text: "#111", line: "rgba(0,0,0,.12)", pill: "rgba(255,255,255,.55)", ret: "#007aff" };
    }
    function metrics() {
      var landscape = window.innerWidth > window.innerHeight;
      var avail = Math.max(150, Math.round(window.innerHeight * (landscape ? 0.42 : 0.46)));
      var suggest = landscape ? 0 : 38;
      var chin = landscape ? 8 : 28;
      var key = Math.max(28, Math.min(landscape ? 34 : 46, Math.floor((avail - suggest - chin - 36) / 4)));
      return { landscape: landscape, key: key, chin: chin, suggest: suggest };
    }
    function editable(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.closest && el.closest("#ce-ios-keyboard")) return false;
      if (el.isContentEditable) return true;
      if (el.readOnly || el.disabled) return false;
      if (el.tagName === "TEXTAREA") return true;
      if (el.tagName !== "INPUT") return false;
      var type = (el.type || "text").toLowerCase();
      return ["text","search","email","url","tel","password","number",""].indexOf(type) !== -1;
    }
    function kindFor(el) {
      var type = el && el.type ? String(el.type).toLowerCase() : "";
      if (type === "tel") return "tel";
      if (type === "number") return "pad";
      return "alpha";
    }
    function rowsFor() {
      if (layout === "number") return NUMBER;
      if (layout === "symbol") return SYMBOL;
      if (layout === "pad") return PAD;
      if (layout === "tel") return TEL;
      return ALPHA;
    }
    function returnLabel() {
      var hint = field && field.getAttribute ? (field.getAttribute("enterkeyhint") || "") : "";
      var type = field && field.type ? String(field.type).toLowerCase() : "";
      if (hint === "search" || type === "search") return "search";
      if (hint === "go" || type === "url" || type === "email") return "go";
      if (hint === "send") return "send";
      if (hint === "done" || layout === "pad" || layout === "tel") return "done";
      if (hint === "next") return "next";
      return "return";
    }
    function shown(id) {
      if (id.length === 1 && (shift || caps) && id >= "a" && id <= "z") return id.toUpperCase();
      if (id === "shift") return caps ? "⇪" : "⇧";
      if (id === "back") return "⌫";
      if (id === "space") return "";
      if (id === "return") return returnLabel();
      return id;
    }
    function special(id) {
      return id === "shift" || id === "back" || id === "123" || id === "ABC" || id === "#+=" || id === "space" || id === "return";
    }
    function flexOf(id) {
      if (id === "space") return "4";
      if (id === "return" || id === "123" || id === "ABC" || id === "#+=") return "1.6";
      if (id === "shift" || id === "back") return "1.35";
      return "1";
    }
    function paint() {
      var colors = palette();
      var size = metrics();
      root.textContent = "";
      root.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:2147483647;box-sizing:border-box;display:block;padding:" + (size.suggest ? "0" : "6px") + " 3px " + size.chin + "px;background:" + colors.bg + ";color:" + colors.text + ";font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;user-select:none;-webkit-user-select:none;touch-action:none;";
      if (size.suggest) {
        var bar = document.createElement("div");
        bar.id = "ce-ios-keyboard-suggest";
        bar.style.cssText = "display:flex;gap:8px;align-items:center;height:" + size.suggest + "px;padding:0 8px;border-bottom:1px solid " + colors.line + ";";
        for (var s = 0; s < 3; s++) {
          var pill = document.createElement("div");
          pill.id = "ce-ios-keyboard-suggest-" + s;
          pill.style.cssText = "flex:1;height:26px;border-radius:6px;background:" + colors.pill + ";";
          bar.appendChild(pill);
        }
        root.appendChild(bar);
      }
      var rows = rowsFor();
      for (var r = 0; r < rows.length; r++) {
        var row = document.createElement("div");
        row.id = "ce-ios-keyboard-row-" + r;
        var inset = layout === "alpha" && r === 1;
        row.style.cssText = "display:flex;gap:6px;margin-top:" + (r === 0 && size.suggest ? "8px" : "8px") + ";padding:0 " + (inset ? "16px" : "0") + ";";
        var keys = rows[r];
        for (var k = 0; k < keys.length; k++) {
          var id = keys[k];
          var key = document.createElement("div");
          key.id = "ce-ios-key-" + encodeURIComponent(id);
          key.setAttribute("data-key", id);
          key.setAttribute("role", "button");
          var wide = special(id);
          var bg = id === "return" ? colors.ret : wide ? colors.special : colors.key;
          var fg = id === "return" ? "#fff" : colors.text;
          var weight = id === "return" || id.length > 1 ? "500" : "400";
          var font = id.length > 1 ? "16px" : "22px";
          key.style.cssText = "flex:" + flexOf(id) + ";height:" + size.key + "px;border-radius:5px;background:" + bg + ";color:" + fg + ";display:flex;align-items:center;justify-content:center;font-size:" + font + ";font-weight:" + weight + ";box-shadow:0 1px 0 rgba(0,0,0,.35);";
          key.textContent = shown(id);
          row.appendChild(key);
        }
        root.appendChild(row);
      }
    }
    function fireViewport() {
      var vv = window.visualViewport;
      if (!vv) return;
      try { vv.dispatchEvent(new Event("resize")); } catch (e) {}
      try { vv.dispatchEvent(new Event("scroll")); } catch (e) {}
    }
    function keyboardTop() {
      return window.innerHeight - root.offsetHeight;
    }
    function scrollField(el) {
      var gap = 12;
      var parent = el.parentElement;
      var hops = 0;
      while (parent && hops < 16) {
        hops += 1;
        var scroller = null;
        if (parent === document.body || parent === document.documentElement) {
          scroller = document.scrollingElement || document.documentElement;
        } else {
          var oy = getComputedStyle(parent).overflowY;
          if ((oy === "auto" || oy === "scroll" || oy === "overlay") && parent.scrollHeight > parent.clientHeight + 2) scroller = parent;
        }
        if (scroller) {
          var rect = el.getBoundingClientRect();
          var bounds = scroller.getBoundingClientRect();
          var visibleBottom = Math.min(bounds.bottom, keyboardTop() - gap);
          var delta = rect.bottom - visibleBottom;
          if (delta > 1) scroller.scrollTop += delta;
          var visibleTop = Math.max(bounds.top, 0);
          if (rect.top < visibleTop + gap) scroller.scrollTop -= (visibleTop + gap) - rect.top;
          if (scroller === document.scrollingElement || scroller === document.documentElement || scroller === document.body) break;
        }
        parent = parent.parentElement;
      }
    }
    function openInset() {
      var inset = root.offsetHeight;
      if (!document.body || inset < 20) return;
      if (savedBodyPad == null) savedBodyPad = document.body.style.paddingBottom || "";
      document.body.style.paddingBottom = savedBodyPad ? "calc(" + savedBodyPad + " + " + inset + "px)" : inset + "px";
      if (savedPad == null) savedPad = document.documentElement.style.scrollPaddingBottom || "";
      document.documentElement.style.scrollPaddingBottom = inset + "px";
      state.VvOpen = true;
      state.VvInset = inset;
    }
    function alignField() {
      var el = field;
      var inset = root.offsetHeight;
      if (!el || !document.body || inset < 20) return;
      if (savedBodyTransform != null) document.body.style.transform = savedBodyTransform;
      scrollField(el);
      var overlap = Math.ceil(el.getBoundingClientRect().bottom - (keyboardTop() - 12));
      if (overlap > 1) {
        if (savedBodyTransform == null) savedBodyTransform = document.body.style.transform || "";
        var base = savedBodyTransform;
        document.body.style.transform = base ? base + " translateY(-" + overlap + "px)" : "translateY(-" + overlap + "px)";
      } else if (savedBodyTransform != null) {
        document.body.style.transform = savedBodyTransform;
        savedBodyTransform = null;
      }
      fireViewport();
    }
    function closeInset() {
      if (document.body) {
        if (savedBodyPad != null) {
          document.body.style.paddingBottom = savedBodyPad;
          savedBodyPad = null;
        }
        if (savedBodyTransform != null) {
          document.body.style.transform = savedBodyTransform;
          savedBodyTransform = null;
        }
      }
      if (savedPad != null) {
        document.documentElement.style.scrollPaddingBottom = savedPad;
        savedPad = null;
      }
      state.VvOpen = false;
      state.VvInset = 0;
      fireViewport();
    }
    function setNativeValue(el, value) {
      var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) desc.set.call(el, value);
      else el.value = value;
    }
    function focusField() {
      if (field && document.activeElement !== field) {
        try { field.focus(); } catch (e) {}
      }
      return field && editable(field) ? field : editable(document.activeElement) ? document.activeElement : null;
    }
    function insert(text) {
      var el = focusField();
      if (!el) return;
      var ok = false;
      try { ok = document.execCommand("insertText", false, text); } catch (e) {}
      if (!ok && typeof el.selectionStart === "number") {
        var start = el.selectionStart;
        var end = el.selectionEnd;
        setNativeValue(el, el.value.slice(0, start) + text + el.value.slice(end));
        el.selectionStart = el.selectionEnd = start + text.length;
        el.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, inputType: "insertText", data: text }));
      }
      alignField();
    }
    function removeChar() {
      var el = focusField();
      if (!el) return;
      if (typeof el.selectionStart === "number") {
        var start = el.selectionStart;
        var end = el.selectionEnd;
        if (start === end && start > 0) start -= 1;
        if (start === end) return;
        setNativeValue(el, el.value.slice(0, start) + el.value.slice(end));
        el.selectionStart = el.selectionEnd = start;
        el.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, inputType: "deleteContentBackward" }));
        return;
      }
      try { document.execCommand("delete"); } catch (e) {}
    }
    function pressReturn() {
      var el = focusField();
      if (!el) return;
      if (el.tagName === "TEXTAREA" || el.isContentEditable) {
        insert("\n");
        return;
      }
      var event = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      if (event.defaultPrevented) return;
      if (el.form && typeof el.form.requestSubmit === "function") {
        try { el.form.requestSubmit(); return; } catch (e) {}
      }
      el.blur();
    }
    function press(id) {
      if (id === "shift") {
        if (shift && !caps) { caps = true; shift = false; }
        else if (caps) { caps = false; shift = false; }
        else shift = true;
        paint();
        return;
      }
      if (id === "back") { removeChar(); return; }
      if (id === "space") { insert(" "); return; }
      if (id === "return") { pressReturn(); return; }
      if (id === "123") { layout = "number"; paint(); return; }
      if (id === "ABC") { layout = "alpha"; paint(); return; }
      if (id === "#+=") { layout = "symbol"; paint(); return; }
      var text = id.length === 1 && (shift || caps) && id >= "a" && id <= "z" ? id.toUpperCase() : id;
      insert(text);
      if (shift && !caps) { shift = false; paint(); }
    }
    function stopHold() {
      if (hold) clearTimeout(hold);
      if (repeat) clearInterval(repeat);
      hold = 0;
      repeat = 0;
    }
    root.addEventListener("pointerdown", function (event) {
      var key = event.target && event.target.closest ? event.target.closest("[data-key]") : null;
      if (!key) return;
      event.preventDefault();
      event.stopPropagation();
      var id = key.getAttribute("data-key");
      press(id);
      if (id === "back") {
        stopHold();
        hold = setTimeout(function () {
          repeat = setInterval(removeChar, 45);
        }, 350);
      }
    });
    root.addEventListener("contextmenu", function (event) { event.preventDefault(); });
    window.addEventListener("pointerup", stopHold, {capture:true, signal});
    window.addEventListener("pointercancel", stopHold, {capture:true, signal});
    document.addEventListener("pointerdown", function (event) {
      var node = event.target;
      if (node && node.closest && node.closest("#ce-ios-keyboard")) event.preventDefault();
    }, {capture:true, signal});
    document.addEventListener("focusin", function (event) {
      if (!state.Keyboard) return;
      var el = event.composedPath ? event.composedPath()[0] : event.target;
      if (editable(el)) show(el);
    }, {capture:true, signal});
    document.addEventListener("focusout", function () {
      if (!state.Keyboard) return;
      setTimeout(function () {
        if (!editable(document.activeElement)) hide();
      }, 0);
    }, {capture:true, signal});
    window.addEventListener("resize", function () {
      if (root.style.display === "none") return;
      paint();
      openInset();
      fireViewport();
      alignField();
    }, {signal});
    function show(el) {
      field = el;
      var next = kindFor(el);
      if (layout === "alpha" || layout === "pad" || layout === "tel" || next !== "alpha") layout = next;
      paint();
      openInset();
      fireViewport();
      alignField();
    }
    function hide() {
      root.style.display = "none";
      field = null;
      closeInset();
      stopHold();
    }
    signal.addEventListener("abort", () => {
      state.Keyboard = false;
      hide();
      root.remove();
      restoreHeight?.();
    });
    return {
      sync: function () {
        if (!state.Keyboard) { hide(); return; }
        if (editable(document.activeElement)) show(document.activeElement);
        else hide();
      }
    };
  })();
  if (state.keypad) state.keypad.sync();
  }
})
