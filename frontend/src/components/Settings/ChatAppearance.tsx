import { Combobox } from "@/components/Combobox";
import { SettingsSwitch } from "./SettingsSwitch";
import { mainAppearance, useChatAppearance } from "@/lib/chat-appearance";
import { useSettings } from "@/lib/stores/settings";
import { MIN_PROJECTS_PADDING, MAX_PROJECTS_PADDING, MIN_PROJECTS_ROW_HEIGHT, MAX_PROJECTS_ROW_HEIGHT,
  MIN_PROJECTS_TEXT_SIZE, MAX_PROJECTS_TEXT_SIZE } from "@/lib/projects-metrics";

export function ChatAppearance({ prefix, onOpenEditor }: { prefix: string; onOpenEditor?: () => void }) {
  const { sync, custom } = useChatAppearance();
  useSettings(s => s.editor);
  const value = sync || !custom ? mainAppearance() : custom;
  const { editor, tree } = value;
  const save = (patch: Partial<typeof value>) => useChatAppearance.setState({ custom: { ...value, ...patch } });
  const edit = (patch: Partial<typeof editor>) => save({ editor: { ...editor, ...patch } });
  const field = "min-w-0 rounded border border-zinc-700 bg-zinc-950 px-2 py-1";
  const section = "grid min-w-0 gap-3 rounded-lg border border-zinc-800 p-3 disabled:opacity-60";

  function slider(key: string, label: string, current: number, min: number, max: number, change: (n: number) => void) {
    const id = prefix + "-" + key;
    return <label id={id + "-label"} className="grid grid-cols-[1fr_auto] items-center gap-1">
      {label}
      <span id={id + "-value"} className="tabular-nums text-zinc-400">{key === "lineHeight" && !current ? "Auto" : current + "px"}</span>
      <input id={id} type="range" min={min} max={max} value={current} className="col-span-2 w-full accent-sky-500"
        onChange={e => change(e.target.valueAsNumber)} />
    </label>;
  }

  return <div id={prefix} className="grid max-w-2xl gap-4 py-3 text-sm">
    {onOpenEditor && <section id={prefix + "-settings"} className="grid gap-1">
      <h3 id={prefix + "-settings-title"} className="font-medium">Editor</h3>
      <p id={prefix + "-settings-hint"} className="text-xs text-zinc-400">
        Chat Files use the same settings as the{" "}
        <button id={prefix + "-settings-link"} type="button" onClick={onOpenEditor}
          className="text-sky-300 underline underline-offset-2 hover:text-sky-200">Agent Code Editor</button>,
        including autosave and formatting. You can customize appearance separately below.
      </p>
    </section>}
    <section id={prefix + "-sync"} className="grid gap-1">
      <label id={prefix + "-sync-label"} className="flex items-center gap-2 font-medium">
        <SettingsSwitch id={prefix + "-sync-toggle"} checked={sync}
          onChange={e => useChatAppearance.setState({ sync: e.target.checked, custom: custom ?? value })} />
        Sync to Agent Editor
      </label>
      <p id={prefix + "-hint"} className="text-xs text-zinc-400">
        Follow the main editor and project tree. Turn off sync to customize Chat Mode across folders on this device.
      </p>
    </section>
    <fieldset id={prefix + "-editor"} disabled={sync} className={section}>
      <legend id={prefix + "-editor-title"} className="px-1 font-medium">Editor Appearance</legend>
      <label id={prefix + "-font-label"} className="grid gap-1">Font family
        <input id={prefix + "-font"} className={field} placeholder="Default monospace" value={editor.fontFamily}
          onChange={e => edit({ fontFamily: e.target.value })} />
      </label>
      {slider("fontSize", "Font size", editor.fontSize, 8, 40, fontSize => edit({ fontSize }))}
      {slider("lineHeight", "Line height", editor.lineHeight, 0, 80, lineHeight => edit({ lineHeight }))}
      {([["lineNumbers", "Line numbers", ["on", "off", "relative"]],
         ["renderWhitespace", "Whitespace", ["none", "boundary", "selection", "trailing", "all"]],
         ["cursorStyle", "Cursor", ["line", "block", "underline"]]] as const).map(([key, label, options]) =>
        <label id={prefix + "-" + key + "-label"} key={key} className="flex items-center justify-between gap-2">{label}
          <Combobox id={prefix + "-" + key} value={editor[key]} onValueChange={picked => edit({ [key]: picked })}>
            {options.map(option => <option id={prefix + "-" + key + "-" + option} key={option}>{option}</option>)}
          </Combobox>
        </label>)}
      {([["ligatures", "Font ligatures"], ["wordWrap", "Wrap long lines"], ["minimap", "Minimap"],
         ["stickyScroll", "Sticky scroll"], ["bracketPairs", "Color bracket pairs"]] as const).map(([key, label]) =>
        <label id={prefix + "-" + key + "-label"} key={key} className="flex items-center gap-2">
          <SettingsSwitch id={prefix + "-" + key} checked={editor[key]}
            onChange={e => edit({ [key]: e.target.checked })} />{label}
        </label>)}
    </fieldset>
    <fieldset id={prefix + "-tree"} disabled={sync} className={section}>
      <legend id={prefix + "-tree-title"} className="px-1 font-medium">Tree Appearance</legend>
      {slider("textSize", "Tree text size", tree.textSize, MIN_PROJECTS_TEXT_SIZE, MAX_PROJECTS_TEXT_SIZE,
        textSize => save({ tree: { ...tree, textSize } }))}
      {slider("rowHeight", "Row height", tree.rowHeight, MIN_PROJECTS_ROW_HEIGHT, MAX_PROJECTS_ROW_HEIGHT,
        rowHeight => save({ tree: { ...tree, rowHeight } }))}
      {slider("padding", "Horizontal padding", tree.padding, MIN_PROJECTS_PADDING, MAX_PROJECTS_PADDING,
        padding => save({ tree: { ...tree, padding } }))}
    </fieldset>
    {!sync && <button id={prefix + "-reset"} className="justify-self-start text-sky-300 hover:underline"
      onClick={() => save(mainAppearance())}>Copy current Agent Editor settings</button>}
  </div>;
}
