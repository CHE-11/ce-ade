import { Check, ChevronDown, ListTree, Minus } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { catalogWorkModes, workModeOf, type WorkModeId } from "../../lib/agent-work-modes";
import { cn } from "../../lib/cn";
import { useSettings } from "../../lib/stores/settings";
import { ContextMenu, ContextMenuItem } from "../ContextMenu";
import { WorkModeIcon, workModeColor } from "./WorkModeIcon";

type Props = { remote?:boolean; id: string; disabled?: boolean } & (
  | { optional: true; value?: WorkModeId; onChange: (mode?: WorkModeId) => void }
  | { optional?: false; value: WorkModeId; onChange: (mode: WorkModeId) => void;
      onEdit: (mode: WorkModeId) => void; onDismiss: () => void }
);

export function WorkModePicker(props: Props) {
  const { id, value, disabled } = props;
  const saved = useSettings(state => state.agents.workModes);
  const modes = useMemo(() => catalogWorkModes(), [saved]);
  const selected = modes.find(mode => mode.id === value) ?? (props.optional ? undefined : workModeOf(value));
  const label = selected?.label ?? (value ? "Mode unavailable" : "Keep current mode");
  const trigger = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; right: number } | null>(null);

  const dismiss = () => {
    setMenu(null);
    if (props.optional) trigger.current?.focus({ preventScroll: true });
    else props.onDismiss();
  };

  return (
    <>
      <button id={id} ref={trigger} type="button" aria-label={`Work mode, ${label}`} aria-haspopup="menu"
        aria-expanded={!!menu} disabled={disabled}
        title={props.optional ? selected?.hint ?? label : `${label} mode. ${selected?.hint} Shift+Tab cycles modes.`}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu(menu ? null : { x: rect.left, y: rect.top, right: rect.right });
        }}
        className={cn("inline-flex items-center rounded focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-50",
          props.optional ? "h-7 w-full gap-2 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-left text-xs"
            : "h-6 shrink-0 gap-1 px-1.5 text-[11px] hover:bg-zinc-800",
          selected ? workModeColor(selected.id) : "text-zinc-400")}>
        {selected && <WorkModeIcon id={id + "-icon"} mode={selected.id} className="size-3.5 shrink-0" />}
        <span id={id + "-label"} className="truncate">{label}</span>
        {props.optional && <ChevronDown id={id + "-chevron"} size={13} className="ml-auto shrink-0 text-zinc-500" />}
      </button>
      {menu && (
        <ContextMenu id={id + "-menu"} label="Work mode" x={menu.x} y={menu.y} anchorRight={menu.right} above
          className="max-h-[min(22rem,80vh)] max-w-80 overflow-y-auto" triggerRef={trigger} onClose={() => setMenu(null)}
          onKeyDown={event => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            dismiss();
          }}>
          {props.optional && (
            <ContextMenuItem id={id + "-keep-current"} label="Keep current mode" icon={<Minus id={id + "-keep-icon"} />}
              trailing={!value && <Check id={id + "-keep-check"} />}
              onClick={() => { props.onChange(undefined); dismiss(); }} />
          )}
          {modes.map(item => (
            <ContextMenuItem id={id + "-" + item.id} key={item.id}
              icon={<WorkModeIcon id={id + "-" + item.id + "-glyph"} mode={item.id} className={workModeColor(item.id)} />}
              label={item.label} title={item.hint} labelClassName={workModeColor(item.id)}
              trailing={item.id === selected?.id && <Check id={id + "-" + item.id + "-check"} className="size-3.5 text-zinc-300" />}
              disabled={!!props.remote && !["simple","agent","ask","plan"].includes(item.id)}
              onClick={() => { props.onChange(item.id); dismiss(); }} />
          ))}
          {!props.optional && (
            <ContextMenuItem id={id + "-edit"} icon={<ListTree id={id + "-edit-glyph"} size={12} />}
              label="Edit modes" title="Open the Modes builder"
              onClick={() => { props.onEdit(props.value); dismiss(); }} />
          )}
        </ContextMenu>
      )}
    </>
  );
}
