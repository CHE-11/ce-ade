import { devices, dimension, rotate } from "@/lib/browser-viewport";
import type { BrowserViewport } from "../../../../types/git";

const control = "max-w-full rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-zinc-200 hover:border-zinc-500 focus-visible:outline-sky-400";
type Props = { id: string; preview: BrowserViewport | null; scale: number; change: (p: BrowserViewport | null) => void };
export function BrowserViewportBar({ id, preview: p, scale, change }: Props) {
  return <div id={id} className="flex shrink-0 flex-wrap items-center gap-1 border-b border-zinc-800 bg-zinc-950 p-1 text-xs text-zinc-400">
    <select id={id+"-preset"} className={control} aria-label="Device size" value={p ? p.presetId ?? "Custom" : ""}
      onChange={e => {
        const name = e.target.value;
        if (!name) return change(null);
        const device = devices.find(d => d[1] === name);
        change({ presetId: device?.[1] ?? null, width: device?.[2] ?? p?.width ?? 390, height: device?.[3] ?? p?.height ?? 844, scale: "fit" });
      }}>
      <option id={id+"-fluid"} value="">Responsive</option>
      {["Phones","Tablets","Desktop"].map(group =>
        <optgroup id={id+"-"+group} label={group} key={group}>
          {devices.filter(d => d[0] === group).map(([,name,w,h]) =>
            <option id={id+"-"+w} key={name} value={name}>{name} · {w} × {h}</option>)}
        </optgroup>)}
      <option id={id+"-custom"}>Custom</option>
    </select>
    {p && <>
      {(["width","height"] as const).map(axis =>
        <label id={id+"-"+axis+"-label"} key={axis}>{axis === "height" && "× "}
          <input id={id+"-"+axis} key={p[axis]} aria-label={"Viewport "+axis} type="number" min={100} max={4096}
            className={control+" w-16"} defaultValue={p[axis]}
            onKeyDown={e => {
              if (e.key === "Escape") e.currentTarget.value = String(p[axis]);
              if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
            }}
            onBlur={e => {
              const n = e.currentTarget.valueAsNumber;
              e.currentTarget.value = String(Number.isFinite(n) ? dimension(n) : p[axis]);
              if (Number(e.currentTarget.value) !== p[axis]) change({ ...p, [axis]: Number(e.currentTarget.value), presetId: null });
            }} />
        </label>)}
      <button id={id+"-rotate"} className={control} title="Swap width and height" onClick={() => change(rotate(p))}>Rotate</button>
      <select id={id+"-scale"} aria-label="Preview scale" className={control} value={p.scale}
        onChange={e => change({ ...p, scale: e.target.value === "fit" ? "fit" : Number(e.target.value) })}>
        <option id={id+"-fit"} value="fit">Fit {p.scale === "fit" && Math.round(scale * 100)+"%"}</option>
        {[25,50,75,100,125,150].map(n => <option id={id+"-scale-"+n} key={n} value={n/100}>{n}%</option>)}
      </select>
      <button id={id+"-reset"} className={control} onClick={() => change(null)}>Reset</button>
    </>}
  </div>;
}
