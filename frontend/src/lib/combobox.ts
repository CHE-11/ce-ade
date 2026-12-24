import { Children, isValidElement, type ReactNode } from "react";

export type Choice = {
  id: string;
  value: string;
  label: string;
  disabled?: boolean;
  group?: { id: string; label: string };
};

type OptionProps = { id?: string; value?: string | number; disabled?: boolean; label?: string; children?: ReactNode };

// Keep the declarative option/optgroup markup and native string serialization at the form boundary.
export function readOptions(children: ReactNode, base: string, group?: Choice["group"]): Choice[] {
  const result: Choice[] = [];
  Children.forEach(children, (child, index) => {
    if (!isValidElement<OptionProps>(child)) return;
    const props = child.props;
    const id = props.id ?? base + "-" + index;
    if (child.type === "optgroup") {
      result.push(...readOptions(props.children, id, { id, label: props.label ?? "" }));
    } else if (child.type === "option") {
      const label = props.label ?? Children.toArray(props.children).join("").trim();
      result.push({ id, group, label, value: String(props.value ?? label), disabled: props.disabled });
    }
  });
  return result;
}

export function filterChoices<T extends Choice>(options: T[], query: string) {
  const needle = query.trim().toLowerCase();
  return needle ? options.filter(option => option.label.toLowerCase().includes(needle)) : options;
}

export function selectedChoice<T extends Choice>(options: T[], value: string | number | undefined) {
  return value === undefined ? options.find(option => !option.disabled)
    : options.find(option => option.value === String(value));
}

export function navigate(options: Choice[], active: string | undefined, key: string) {
  const enabled = options.filter(option => !option.disabled);
  const index = enabled.findIndex(option => option.value === active);
  switch (key) {
    case "Home": return enabled[0];
    case "End": return enabled.at(-1);
    case "ArrowUp": return enabled[index < 0 ? enabled.length - 1 : Math.max(0, index - 1)];
    case "ArrowDown": return enabled[Math.min(index + 1, enabled.length - 1)];
  }
}

export function typeAhead(options: Choice[], active: string | undefined, prefix: string) {
  const start = options.findIndex(option => option.value === active) + 1;
  const match = (option: Choice) => !option.disabled && option.label.toLowerCase().startsWith(prefix.toLowerCase());
  return options.slice(start).find(match) ?? options.slice(0, start).find(match);
}

export function menuPosition(rect: Pick<DOMRect, "top" | "bottom" | "width" | "left">, width: number, height: number, rows: number, search: boolean) {
  const above = rect.top - 12;
  const below = height - rect.bottom - 12;
  const desired = Math.min(320, Math.max(rows, 1) * 30 + 10 + (search ? 40 : 0));
  const flip = below < desired && above > below;
  const maxWidth = Math.max(0, Math.min(width - 16, Math.max(420, rect.width)));
  return {
    minWidth: Math.min(Math.max(rect.width, search ? 216 : 156), maxWidth),
    maxWidth,
    maxHeight: Math.max(0, Math.min(320, flip ? above : below)),
    left: Math.max(8, Math.min(rect.left, width - 8)),
    bottom: flip ? height - rect.top + 4 : undefined,
    top: flip ? undefined : rect.bottom + 4,
  };
}
