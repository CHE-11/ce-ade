import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { BrowserDevtoolsDivider } from "@/components/Editor/BrowserDevtoolsDivider";
import { BrowserViewportBar } from "@/components/Editor/BrowserViewportBar";
import { BrowserViewportHandles } from "@/components/Editor/BrowserViewportHandles";
import { BrowserTab } from "@/components/Editor/BrowserTab";
import { BrowserSettings } from "@/components/Settings/BrowserSettings";
import { fixture } from "./browser-test-services";
import { controlPreview } from "@/lib/browser-client";
import type { BrowserViewport } from "../../types/git";
import styles from "../src/index.css?inline";

function Controls() {
  const [preview, change] = useState<BrowserViewport | null>(null);
  const [ratio, setRatio] = useState(0.62);
  return <main id="controls">
    <BrowserViewportBar id="device" area={{width:600,height:700}} preview={preview} scale={0.5} change={change} />
    <BrowserDevtoolsDivider id="divider" width={1008} ratio={ratio} change={setRatio} />
    {preview && <BrowserViewportHandles id="handle" area={{ width: 600, height: 700 }}
      preview={preview} scale={0.5} change={change} />}
  </main>;
}

const style = document.createElement("style");
style.id = "fixture-style";
style.textContent = "#divider,button[id^=handle-]{position:static;display:block;width:50px;height:30px;margin:10px}";
document.head.append(style);
const root = createRoot(document.body);
flushSync(() => root.render(<Controls />));

export function previewHeader() {
  const sheet = document.createElement("style");
  sheet.id = "header-test-style";
  sheet.textContent = styles;
  document.head.append(sheet);
  for (const key of ["iphone-16","installed"]) {
    flushSync(() => document.getElementById("device-"+key)!.click());
  }
}
function selectOption(id: string, option: string) {
  flushSync(() => document.getElementById(id)!.click());
  flushSync(() => document.getElementById(option)!.click());
}

export function check() {
  document.getElementById("header-test-style")?.remove();
  const byId = (id: string) => document.getElementById(id) as HTMLInputElement;
  const assert = (ok: boolean, message: string) => { if (!ok) throw Error(message); };
  const size = () => [byId("device-width").value, byId("device-height").value].join("x");
  for (const [key, expected] of [["iphone-16","393x852"],["ipad-air","820x1180"],["laptop","1280x800"],["responsive","576x676"]]) {
    flushSync(() => byId("device-"+key).click());
    assert(size() === expected && byId("device-"+key).getAttribute("aria-pressed") === "true", key);
  }
  flushSync(() => byId("device-full").click());
  assert(!byId("device-width"), "full size");
  selectOption("device-preset", "device-option-modern");
  for (const key of ["cutout","homeBar","installed","keyboard"]) {
    const button = byId("device-"+key);
    const before = button.getAttribute("aria-pressed");
    flushSync(() => button.click());
    assert(button.getAttribute("aria-pressed") !== before && !!button.title, key);
  }
  assert(size() === "390x844", "preset");
  flushSync(() => byId("device-rotate").click());
  assert(size() === "844x390", "rotate");
  const width = byId("device-width");
  width.focus();
  width.value = "427";
  flushSync(() => width.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  assert(size() === "427x390" && byId("device-preset").textContent === "Responsive", "custom size");
  selectOption("device-scale", "device-scale-50");
  assert(byId("device-scale").textContent === "50%", "manual scale");
  for (const [id,key] of [["divider","ArrowRight"],["handle-width","ArrowRight"],["handle-height","ArrowUp"]]) {
    flushSync(() => byId(id).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
  }
  assert(size() === "428x389" && byId("divider").getAttribute("aria-valuenow") === "63", "keyboard resizing");
  // Keep pointer targets stationary across asynchronous host resizes.
  byId("device").style.display = "none";
  return size();
}

export function finish() {
  const ratio = document.getElementById("divider")!.getAttribute("aria-valuenow");
  const size = ["width", "height"].map(axis => (document.getElementById("device-"+axis) as HTMLInputElement).value);
  flushSync(() => document.getElementById("device-reset")!.click());
  return [ratio, ...size, !document.getElementById("device-width")];
}

// Test the actual editor component against an in-memory command boundary.
export async function editor() {
  const keys = ["b0000000000000001", "b0000000000000002"];
  const label = "browser-" + keys[0];
  const layout = () => fixture.layouts.get(label);
  const find = (id: string) => document.getElementById(id) as HTMLInputElement;
  const wait = async (name: string, ready: () => unknown) => {
    for (let i = 0; i < 80; i++) {
      if (ready()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error("Timed out waiting for " + name);
  };
  style.textContent = `
    .flex {display:flex} .flex-col {flex-direction:column} .flex-1 {flex:1 1 0%}
    .min-w-0 {min-width:0} .min-h-0 {min-height:0} .flex-wrap {flex-wrap:wrap}
    .shrink-0 {flex-shrink:0} .relative {position:relative} .absolute {position:absolute}
    .overflow-auto {overflow:auto} .overflow-hidden {overflow:hidden}
    [role=separator]{width:8px} form {height:36px} svg{height:14px}
  `;
  function render(group: string, active = true, width = 900) {
    flushSync(() => root.render(<>
      <BrowserSettings busy={false} value="internal" error={null} onChange={() => {}} zoom={80} devtoolsZoom={90} onZoomChange={() => {}} />
      <div id="overlay" />
      {keys.map((key,i) => <div id={"group-"+key} key={i ? key : group} style={{display:"flex", width, height:500}}>
        <BrowserTab active={i === 1 || active} defaultDevtoolsZoom={i === 0 ? 100 : undefined} tab={{kind:"browser", key, pinned:false,
          id:key+"@"+group, title:"Fixture", url:"https://fixture.invalid", zoom:120}} />
      </div>)}
    </>));
  }
  render("left");
  const toggle = () => find("settings-browser-debug-enabled");
  const tools = (i = 0) => find("browser-devtools-"+keys[i]);
  await wait("settings and browser", () => toggle() && !tools().disabled);
  for (const target of ["cache", "site"]) {
    const button = find("browser-clear-"+target+"-"+keys[0]);
    await wait("clear "+target, () => !button.disabled);
    button.click();
    await wait("cleared "+target, () => fixture.cleared.includes([label,target,"https://fixture.invalid"].join("|")));
  }
  if (toggle().checked || !find("settings-browser-debug-warning")) throw Error("Missing opt-in");
  tools().click();
  await wait("opt-in guidance", () => find("browser-native-"+label));
  if (fixture.native) throw Error("Unexpected native tools");
  find("browser-native-"+label).click();
  await wait("explicit native tools", () => fixture.native === 1);
  toggle().click();
  await wait("debug preference", () => toggle().checked && !toggle().disabled);
  fixture.fail = true;
  tools().click();
  await wait("attachment error", () => find("browser-retry-"+label));
  fixture.fail = false;
  find("browser-retry-"+label).click();
  tools(1).click();
  await wait("both docks", () => layout()?.inspector && fixture.layouts.get("browser-"+keys[1])?.inspector);
  const zoomTools = (action: string) => find("browser-inspector-zoom-"+action+"-"+keys[0]);
  zoomTools("in").click();
  await wait("independent inspector zoom", () => layout()?.inspector?.zoom === 1.1);
  if (layout()?.zoom !== 1.2 || fixture.layouts.get("browser-"+keys[1])?.inspector?.zoom !== 0.9)
    throw Error("Inspector zoom changed another surface");
  if (layout()!.inspector!.y < zoomTools("reset").getBoundingClientRect().bottom)
    throw Error("Inspector covers its zoom controls");
  const bar = "browser-viewport-"+label+"-";
  if (find(bar+"mobile")) throw Error("Mobile actions in full size");
  await controlPreview(label, "viewport", { preset: "iphone-16", installed: true });
  if (layout()?.viewport?.environment?.top !== 59 || find(bar+"installed").ariaPressed !== "true")
    throw Error("The agent preview did not reach the visible toolbar and page");
  find(bar+"rotate").click();
  const state = await controlPreview(label, "devtools", { command: "status" });
  if (state.preview?.width !== 852) throw Error("The agent did not see the toolbar rotation");
  await controlPreview(label, "viewport", { preset: "full" });
  if (layout()?.viewport || !layout()?.inspector) throw Error("Agent reset did not preserve the inspector");
  selectOption(bar+"preset", bar+"option-laptop");
  await wait("laptop layout", () => layout()?.viewport?.width === 1280);
  if (find(bar+"mobile")) throw Error("Mobile actions on desktop");
  selectOption(bar+"preset", bar+"option-modern");
  await wait("phone layout", () => layout()?.viewport?.width === 390);
  const viewport = JSON.stringify(layout()?.viewport);
  zoomTools("reset").click();
  await wait("reset inspector zoom", () => layout()?.inspector?.zoom === 1);
  zoomTools("out").click();
  await wait("smaller inspector", () => layout()?.inspector?.zoom === 0.9);
  if (JSON.stringify(layout()?.viewport) !== viewport || layout()?.zoom !== 1.2)
    throw Error("Inspector zoom affected device emulation");
  const checkRows = () => {
    const row = find(bar+"mobile");
    const buttons = row.querySelectorAll("button").length;
    const { top, bottom } = row.getBoundingClientRect();
    const sizing = find(bar+"sizing").getBoundingClientRect().bottom;
    const page = layout()!.page.y;
    // WebView2 rounds adjacent DOMRect edges independently at fractional DPI.
    if (buttons !== 4 || top + 0.001 < sizing || page + 1 < bottom)
      throw Error("Viewport rows overlap " + JSON.stringify({ buttons, top, bottom, sizing, page, scrollY }));
  };
  checkRows();
  for (const key of ["installed","cutout","homeBar","keyboard"] as const) {
    find(bar+key).click();
    await wait(key, () => layout()?.viewport?.environment?.[key] === (key === "installed" || key === "keyboard"));
  }
  if (layout()?.viewport?.environment?.top !== 47 || find(bar+"installed").ariaPressed !== "true")
    throw Error("Installed geometry changed with decorations");
  find(bar+"rotate").click();
  await wait("landscape", () => layout()?.viewport?.environment?.left === 47);
  find(bar+"rotate").click();
  await wait("portrait", () => layout()?.viewport?.width === 390);
  if (fixture.layouts.get("browser-"+keys[1])?.viewport) throw Error("Preview leaked across tabs");
  find("overlay").setAttribute("data-covers-browser", "");
  await wait("covered surfaces", () => [...fixture.layouts.values()].every(l => !l.visible));
  find("overlay").removeAttribute("data-covers-browser");
  await wait("restored surfaces", () => layout()?.visible);
  render("left", false);
  await wait("inactive browser", () => !layout()?.visible);
  render("right", true, 540);
  await wait("moved browser", () => layout()?.viewport?.width === 390 && layout()!.inspector!.x < 400);
  if (layout()?.inspector?.zoom !== 0.9) throw Error("Moved inspector lost zoom");
  checkRows();
  find("browser-select-"+keys[0]).click();
  await wait("picker", () => find("browser-send-"+keys[0]));
  find("browser-send-"+keys[0]).click();
  if (fixture.selected !== "fixture/test" || fixture.selector !== "#target") throw Error("Wrong agent context");
  tools().click();
  await wait("full width", () => layout()?.page.width === 540 && !layout()?.inspector && layout()?.zoom === 1.2);
  tools(1).click();
  toggle().click();
  await wait("disabled", () => !toggle().checked && !toggle().disabled);
  root.unmount();
  return true;
}
