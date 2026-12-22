import { useEffect, useState } from "react";
export type Theme = "system" | "light" | "dark";
export function useTheme() {
  const [theme, set] = useState<Theme>(() => (document.documentElement.dataset.theme as Theme) || "system");
  useEffect(() => {
    const system = matchMedia("(prefers-color-scheme: dark)");
    function apply() {
      const root = document.documentElement;
      if (theme === "system") delete root.dataset.theme;
      else root.dataset.theme = theme;
      const dark = theme === "dark" || (theme === "system" && system.matches);
      document
        .querySelectorAll('meta[name="theme-color"]')
        .forEach((node) => node.setAttribute("content", dark ? "#101217" : "#f4f5f7"));
    }
    apply();
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [theme]);
  return [
    theme,
    (next: Theme) => {
      set(next);
      try {
        localStorage.setItem("appearance", next);
      } catch {}
    },
  ] as const;
}
