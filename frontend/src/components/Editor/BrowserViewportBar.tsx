import { ChevronDown, Laptop, Maximize2, RotateCcw, RotateCw, Scaling, Smartphone, Tablet, ZoomIn } from "lucide-react";
import { customSize, devices, dimension, mobile, preset, profile, rotate } from "@/lib/browser-viewport";
import { cn } from "@/lib/cn";
import type { BrowserViewport } from "../../../../types/git";

const control = "h-7 max-w-full rounded-md border border-zinc-700 bg-zinc-900 px-1 text-zinc-200 hover:border-zinc-500 focus-visible:outline-sky-400";
const quick = [
  ["full", "Full size", Maximize2], ["iphone-16", "iPhone 16", Smartphone],
  ["ipad-air", "iPad Air", Tablet], ["laptop", "Laptop", Laptop], ["responsive", "Responsive", Scaling],
] as const;
const toggles = [
  ["cutout", "Cutout", "Show the camera cutout or notch"],
  ["homeBar", "Home bar", "Show the gesture indicator"],
  ["installed", "Installed", "Preview a standalone web app with device safe areas"],
  ["keyboard", "Keyboard", "Show the iOS keyboard when a text field has focus"],
] as const;

function Tool({ id, label, icon: Icon, pressed, click }: {
  id: string; label: string; icon: React.ComponentType<{id: string}>; pressed?: boolean; click: () => void;
}) {
  return <button id={id} type="button" title={label} aria-label={label} aria-pressed={pressed} onClick={click}
    className={cn("grid size-7 place-items-center rounded-md hover:bg-zinc-800 hover:text-white focus-visible:outline-sky-400 [&>svg]:size-4",
      pressed && "bg-sky-500 text-white hover:bg-sky-400")}>
    <Icon id={id+"-icon"} />
  </button>;
}
type Props = { id: string; preview: BrowserViewport | null; scale: number; area: {width: number; height: number}; change: (p: BrowserViewport | null) => void };
export function BrowserViewportBar({ id, preview: p, scale, area, change }: Props) {
  const active = p ? profile(p)?.id ?? "responsive" : "full";
  const select = (name: string) => {
    if (name === "full") return change(null);
    change(preset(name, area.width - 24, area.height - 24));
  };
  return <div id={id} className="shrink-0 bg-zinc-950 text-xs text-zinc-400">
    <div id={id+"-sizing"} className="flex min-h-9 flex-wrap items-center justify-center gap-1 border-b border-zinc-800 p-1">
      <div id={id+"-quick"} className="flex flex-wrap border-r border-zinc-800 pr-1">
        {quick.map(([key,label,icon]) => <Tool id={id+"-"+key} key={key} label={label} icon={icon}
          pressed={active === key} click={() => select(key)} />)}
      </div>
      <div id={id+"-picker"} className="relative max-w-full">
        <select id={id+"-preset"} className={cn(control,"w-36 appearance-none pl-2 pr-5")} aria-label="Device size" value={active}
          onChange={e => select(e.target.value)}>
          <option id={id+"-fluid"} value="full">Full size</option>
          <option id={id+"-custom"} value="responsive">Responsive</option>
          {["Phones","Tablets","Desktop"].map(group =>
            <optgroup id={id+"-"+group} label={group} key={group}>
              {devices.filter(d => d.group === group).map(d =>
                <option id={id+"-option-"+d.id} key={d.id} value={d.id}>{d.name} · {d.width} × {d.height}</option>)}
            </optgroup>)}
        </select>
        <ChevronDown id={id+"-chevron"} aria-hidden className="pointer-events-none absolute top-2 right-1 size-3"/>
      </div>
      {p && <>
        {(["width","height"] as const).map(axis =>
          <label id={id+"-"+axis+"-label"} key={axis}>{axis === "height" && "× "}
            <input id={id+"-"+axis} key={p[axis]} aria-label={"Viewport "+axis} type="number" min={100} max={4096}
              className={cn(control,"w-16")} defaultValue={p[axis]}
              onKeyDown={e => {
                if (e.key === "Escape") e.currentTarget.value = String(p[axis]);
                if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
              }}
              onBlur={e => {
                const n = e.currentTarget.valueAsNumber;
                e.currentTarget.value = String(Number.isFinite(n) ? dimension(n) : p[axis]);
                if (Number(e.currentTarget.value) !== p[axis]) change(customSize(p, { [axis]: Number(e.currentTarget.value) }));
              }} />
          </label>)}
        <Tool id={id+"-rotate"} label="Swap width and height" icon={RotateCw} click={() => change(rotate(p))}/>
        <label id={id+"-zoom"} title="Preview scale" className="flex items-center gap-1 border-x border-zinc-800 px-1">
          <ZoomIn id={id+"-zoom-icon"} aria-hidden className="size-3.5"/>
          <select id={id+"-scale"} aria-label="Preview scale" className={control} value={p.scale}
          onChange={e => change({ ...p, scale: e.target.value === "fit" ? "fit" : Number(e.target.value) })}>
          <option id={id+"-fit"} value="fit">Fit {p.scale === "fit" && Math.round(scale * 100)+"%"}</option>
          {[25,50,75,100,125,150].map(n => <option id={id+"-scale-"+n} key={n} value={n/100}>{n}%</option>)}
        </select>
        </label>
        <Tool id={id+"-reset"} label="Reset viewport" icon={RotateCcw} click={() => change(null)} />
      </>}
    </div>
    {p && mobile(p) && <div id={id+"-mobile"} className="flex min-h-9 flex-wrap items-center justify-center gap-2 border-b border-zinc-800 px-2 py-1">
      {toggles.map(([key,label,title]) =>
        <button id={id+"-"+key} key={key} type="button" title={title} aria-pressed={!!p[key]}
          className="h-7 rounded-md border border-zinc-700 px-2 hover:bg-zinc-800 hover:text-white focus-visible:outline-sky-400 aria-pressed:border-sky-300 aria-pressed:bg-sky-500 aria-pressed:text-white aria-pressed:hover:bg-sky-400"
          onClick={() => change({ ...p, [key]: !p[key] })}>{label}</button>)}
    </div>}
  </div>;
}
