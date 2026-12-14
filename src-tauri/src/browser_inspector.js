function inspectBrowser({ panel, selector }) {
  if (panel === "Console") {
    const logs = window.__ceAdeLogs || [];
    return { rows: logs.slice(-100).reverse().map(({ level, text }) => ({
      text: `[${level}] ${text}`,
    })) };
  }
  if (panel === "Network") {
    const requests = window.__ceAdeNetwork || [];
    return { rows: requests.slice(-100).reverse().map(({ method, url, status, durationMs, error }) => ({
      text: `${status || error || "Failed"}  ${durationMs} ms  ${method} ${url}`,
    })) };
  }

  const node = (selector && document.querySelector(selector)) || document.body || document.documentElement;
  const path = [];
  for (let current = node; current.parentElement; current = current.parentElement) {
    const index = Array.prototype.indexOf.call(current.parentElement.children, current);
    path.unshift(`:nth-child(${index + 1})`);
  }
  const target = [":root", ...path].join(" > ");
  const tag = (el) => {
    const attrs = Array.from(el.attributes, a => ` ${a.name}="${a.value.slice(0, 120)}"`).join("");
    return `<${el.localName}${attrs.slice(0, 500)}>`;
  };
  const rows = [];
  if (node.parentElement) {
    rows.push({ text: "↑ " + tag(node.parentElement), selector: [":root", ...path.slice(0, -1)].join(" > ") });
  }
  rows.push({ text: tag(node) });
  for (let i = 0; i < Math.min(200, node.children.length); i++) {
    const child = node.children[i];
    rows.push({
      text: "  " + tag(child) + (child.childElementCount ? " …" : child.textContent.slice(0, 160)),
      selector: `${target} > :nth-child(${i + 1})`,
    });
  }
  if (node.children.length > 200) rows.push({ text: "  … showing first 200 children" });
  if (!node.childElementCount) rows.push({ text: node.textContent.slice(0, 2000) });
  const style = getComputedStyle(node);
  const properties = ["display", "position", "width", "height", "margin", "padding", "color", "background-color", "font"];
  return { rows, styles: properties.map(key => key + ": " + style.getPropertyValue(key)).join("\n") };
}
