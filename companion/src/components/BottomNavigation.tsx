import { Folders, CircleAlert, Settings, Monitor } from "lucide-react";
// Keep the persisted conversation slots independent of navigation order.
export const tabs = [
  { id: 3, label: "Desktops", Icon: Monitor },
  { id: 0, label: "Projects", Icon: Folders },
  { id: 1, label: "Needs Attention", Icon: CircleAlert },
  { id: 2, label: "Settings", Icon: Settings },
] as const;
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
      {tabs.map(({ label, id: i, Icon }) => {
        const showCount = i === 1 && count > 0;
        return (
          <button
            id={`companion-tab-${i}`}
            key={label}
            aria-current={i === tab ? "page" : undefined}
            onClick={() => onTab(i)}
          >
            {showCount ? (
              <b id="companion-attention-count">{count}</b>
            ) : (
              <Icon size={21} strokeWidth={1.8} />
            )}
            <span>{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
