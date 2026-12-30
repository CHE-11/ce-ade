import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn";

export const contextMenuPanelClass = "min-w-48 rounded-md border border-zinc-700 bg-zinc-900 py-0.5 shadow-2xl";

/** Row height, padding, and text size follow the projects and file explorer settings, which the app text size already scales. */
const itemStyle = {
  minHeight: "var(--explorer-row-height)",
  paddingInline: "var(--explorer-padding)",
  fontSize: "var(--explorer-text-size)",
  lineHeight: 1.25,
  gap: "0.75em",
} as const;

const itemClass =
  "flex w-full items-center justify-between whitespace-nowrap text-left text-zinc-100 hover:bg-zinc-800 focus-visible:bg-zinc-800 focus-visible:outline-none disabled:opacity-40 disabled:hover:bg-transparent [&_svg]:size-[1.1em]";

type ContextMenuProps = {
  id: string;
  label: string;
  x: number;
  y: number;
  /** `y` is the anchor's top edge. The menu opens upward, just above that edge. */
  above?: boolean;
  /** Right edge of the control that opened the menu. Used when the menu must grow left to stay on screen. */
  anchorRight?: number;
  alignRight?: boolean;
  /** Let a dropdown button handle its own toggle without first dismissing on pointerdown. */
  triggerRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  scrollParentId?: string;
  className?: string;
  children: ReactNode;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onEscape?: () => boolean;
  /** Marks this menu so an open parent menu stays open while it is used. */
  nested?: boolean;
  /** Keep this menu open when the pointer lands in a nested menu. */
  retainOnNested?: boolean;
};

export function ContextMenu({
  id,
  label,
  x,
  y,
  above = false,
  anchorRight,
  alignRight = false,
  triggerRef,
  onClose,
  scrollParentId,
  className,
  children,
  onKeyDown,
  onEscape,
  nested = false,
  retainOnNested = false,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState(() => placeContextMenu(x, y, 240, 200, above, anchorRight));

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) {
      return;
    }
    const rect = menu.getBoundingClientRect();
    setPoint(placeContextMenu(alignRight ? x - rect.width : x, y, rect.width, rect.height, above, anchorRight));
    menu.querySelector<HTMLButtonElement>(':is([role="menuitem"], [role="menuitemcheckbox"]):not(:disabled)')?.focus({ preventScroll: true });
  }, [above, alignRight, anchorRight, x, y]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      if (onEscape?.()) {
        return;
      }
      onClose();
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (menuRef.current?.contains(target) || triggerRef?.current?.contains(target))) {
        return;
      }
      if (retainOnNested && target instanceof Element && target.closest("[data-nested-menu]")) {
        return;
      }
      onClose();
    };
    const scroller = scrollParentId ? document.getElementById(scrollParentId) : null;
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("resize", onClose);
    scroller?.addEventListener("scroll", onClose);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("resize", onClose);
      scroller?.removeEventListener("scroll", onClose);
    };
  }, [onClose, onEscape, retainOnNested, scrollParentId, triggerRef]);

  return createPortal(
    <div
      id={id}
      ref={menuRef}
      data-covers-browser=""
      data-nested-menu={nested ? "" : undefined}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      className={cn(contextMenuPanelClass, "fixed z-50", className)}
      style={{ left: point.left, top: point.top }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (!event.defaultPrevented) {
          moveMenuFocus(event);
        }
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

export function ContextMenuSeparator({ id }: { id: string }) {
  return <div id={id} role="separator" className="my-0.5 h-px bg-zinc-800" />;
}

export function ContextMenuItem({
  id,
  icon,
  label,
  title,
  disabled,
  checked,
  danger,
  hasPopup,
  expanded,
  scope,
  labelClassName,
  onClick,
  onContextMenu,
  trailing,
}: {
  id: string;
  icon?: ReactNode;
  label: string;
  title?: string;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
  hasPopup?: boolean;
  expanded?: boolean;
  scope?: string;
  labelClassName?: string;
  onClick: () => void;
  onContextMenu?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  trailing?: ReactNode;
}) {
  return (
    <button
      id={id}
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      data-scope={scope}
      title={title}
      aria-haspopup={hasPopup ? "menu" : undefined}
      aria-expanded={hasPopup ? Boolean(expanded) : undefined}
      className={cn(itemClass, danger && "text-red-300 hover:bg-red-950/70 focus-visible:bg-red-950/70")}
      style={itemStyle}
      disabled={disabled}
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      <span id={`${id}-content`} className="flex min-w-0 items-center gap-[0.4em]">
        {icon != null ? (
          <span
            id={`${id}-icon`}
            className={cn(
              "inline-flex size-[1.1em] shrink-0 items-center justify-center",
              danger ? "text-current" : "text-zinc-400",
            )}
          >
            {icon}
          </span>
        ) : null}
        <span id={`${id}-label`} className={cn("truncate", labelClassName)}>
          {label}
        </span>
      </span>
      {trailing ?? null}
    </button>
  );
}

function placeContextMenu(x: number, y: number, width: number, height: number, above: boolean, anchorRight?: number) {
  const margin = 8;
  const top = above ? y - height - 4 : y;
  let left = x;
  if (anchorRight !== undefined && left + width > window.innerWidth - margin) {
    left = anchorRight - width;
  }
  return clampMenuToViewport(left, top, width, height);
}

export function clampMenuToViewport(x: number, y: number, width: number, height: number) {
  const margin = 8;
  const maxLeft = Math.max(margin, window.innerWidth - width - margin);
  const maxTop = Math.max(margin, window.innerHeight - height - margin);
  return {
    left: Math.min(Math.max(margin, x), maxLeft),
    top: Math.min(Math.max(margin, y), maxTop),
  };
}

function moveMenuFocus(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") {
    return;
  }
  const items = event.currentTarget.querySelectorAll<HTMLButtonElement>(':is([role="menuitem"], [role="menuitemcheckbox"]):not(:disabled)');
  if (items.length === 0) {
    return;
  }
  event.preventDefault();
  const list = [...items];
  const index = list.findIndex((item) => item === document.activeElement);
  if (event.key === "Home") {
    list[0]?.focus();
    return;
  }
  if (event.key === "End") {
    list[list.length - 1]?.focus();
    return;
  }
  const delta = event.key === "ArrowDown" ? 1 : -1;
  const next = index < 0 ? 0 : (index + delta + list.length) % list.length;
  list[next]?.focus();
}
