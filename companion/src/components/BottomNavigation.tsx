import { Folders, CircleAlert, MessagesSquare, Settings } from "lucide-react";
export const tabs = ["Projects", "Needs Attention", "AI Chat", "Settings"] as const;
const icons = [Folders, CircleAlert, MessagesSquare, Settings];
export function BottomNavigation({
  tab,
  onTab,
  count,
}: {
  tab: number;
  onTab: (n: number) => void;
  count: number;
}) {
  return (
    <nav id="companion-navigation" aria-label="Main">
      {tabs.map((label, i) => {
        const Icon = icons[i];
        return (
          <button
            id={`companion-tab-${i}`}
            key={label}
            aria-current={i === tab ? "page" : undefined}
            onClick={() => onTab(i)}
          >
            <Icon size={21} strokeWidth={1.8} />
            <span>{label}</span>
            {i === 1 && count > 0 && <b>{count}</b>}
          </button>
        );
      })}
    </nav>
  );
}
