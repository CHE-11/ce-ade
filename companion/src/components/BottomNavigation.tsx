import { Folders, CircleAlert, FileCode2, Settings, Monitor, MonitorX } from "lucide-react";
// Keep the persisted conversation slots independent of navigation order.
export const tabs = [
  { id: 3, label: "Desktops", Icon: Monitor },
  { id: 0, label: "Projects", Icon: Folders },
  { id: 1, label: "Needs Attention", Icon: CircleAlert },
  { id: 4, label: "Files", Icon: FileCode2 },
  { id: 2, label: "Settings", Icon: Settings },
] as const;
export function BottomNavigation({
  tab,
  onTab,
  count,
  files = false,
  connectionProblem = false,
}: {
  tab: number;
  onTab: (n: number) => void;
  count: number;
  /** The computer lets this device look at its workspaces. */
  files?: boolean;
  connectionProblem?: boolean;
}) {
  return (
    <nav id="companion-navigation" aria-label="Main">
      {tabs.filter(({ id }) => files || id !== 4).map(({ label, id: i, Icon }) => {
        const showCount = i === 1 && count > 0;
        const warning = i === 3 && connectionProblem;
        return (
          <button
            id={`companion-tab-${i}`}
            key={label}
            aria-current={i === tab ? "page" : undefined}
            aria-description={warning ? "Desktop connection problem" : undefined}
            title={warning ? "Desktop connection problem" : undefined}
            onClick={() => onTab(i)}
          >
            {showCount ? (
              <b id="companion-attention-count">{count}</b>
            ) : warning ? (
              <MonitorX className="danger" size={21} strokeWidth={1.8} />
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
