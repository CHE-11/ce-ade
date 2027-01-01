import type { ComponentPropsWithRef } from "react";
import { cn } from "@/lib/cn";

type SettingsSwitchProps = Omit<ComponentPropsWithRef<"input">, "type"> & { id: string };

export function SettingsSwitch({ id, className, role = "switch", ...props }: SettingsSwitchProps) {
  return (
    <input
      id={id}
      type="checkbox"
      role={role}
      {...props}
      className={cn(
        "relative inline-flex h-4.5 w-8 shrink-0 cursor-pointer appearance-none items-center rounded-full border border-zinc-500 bg-zinc-800 align-middle shadow-inner",
        "before:absolute before:left-0.5 before:size-3 before:rounded-full before:bg-zinc-300 before:shadow-sm",
        "checked:border-sky-500 checked:bg-sky-600 checked:before:translate-x-3.5 checked:before:bg-white",
        "indeterminate:border-sky-500 indeterminate:bg-sky-600/50 indeterminate:before:translate-x-1.75 indeterminate:before:bg-white",
        "enabled:hover:border-sky-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500",
        "disabled:cursor-not-allowed disabled:opacity-45 motion-safe:transition-colors motion-safe:before:transition-transform",
        className,
        "mt-[3px]",
      )}
    />
  );
}
