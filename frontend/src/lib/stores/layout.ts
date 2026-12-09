import { create } from "zustand";
import { readState, writeState } from "../workspace-state";

export type SideView = "explorer" | "search" | "scm" | "security";
export type BottomTab = "terminal" | "agent" | "activity";

export type LayoutState = {
  sideView: SideView;
  sideOpen: boolean;
  sideWidth: number;
  bottomOpen: boolean;
  bottomHeight: number;
  bottomTab: BottomTab;
  agentOpen: boolean;
  agentWidth: number;
  zen: boolean;
};

const KEY = "layout";
const SIDE_VIEWS: SideView[] = ["explorer", "search", "scm", "security"];
const BOTTOM_TABS: BottomTab[] = ["terminal", "agent", "activity"];

export const LAYOUT_LIMITS = {
  side: { min: 180, max: 720, initial: 280 },
  agent: { min: 300, max: 900, initial: 400 },
  bottom: { min: 120, max: 900, initial: 260 },
};

const DEFAULTS: LayoutState = {
  sideView: "explorer",
  sideOpen: true,
  sideWidth: LAYOUT_LIMITS.side.initial,
  bottomOpen: false,
  bottomHeight: LAYOUT_LIMITS.bottom.initial,
  bottomTab: "terminal",
  agentOpen: true,
  agentWidth: LAYOUT_LIMITS.agent.initial,
  zen: false,
};

function clamp(value: unknown, limits: { min: number; max: number; initial: number }) {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(limits.max, Math.max(limits.min, Math.round(value))) : limits.initial;
}

let scope: string | null = null;

function scopedKey(project: string | null) {
  return project ? `${KEY}:${project}` : KEY;
}

/** Reads the saved layout for a project, then the last layout used anywhere. Missing or unknown values fall back to the defaults. */
export function savedLayout(project: string | null = null): LayoutState {
  const raw = readState<Partial<LayoutState> | null>(scopedKey(project), null) ?? readState<Partial<LayoutState> | null>(KEY, null) ?? {};
  return {
    sideView: SIDE_VIEWS.includes(raw.sideView as SideView) ? (raw.sideView as SideView) : DEFAULTS.sideView,
    sideOpen: typeof raw.sideOpen === "boolean" ? raw.sideOpen : DEFAULTS.sideOpen,
    sideWidth: clamp(raw.sideWidth, LAYOUT_LIMITS.side),
    bottomOpen: typeof raw.bottomOpen === "boolean" ? raw.bottomOpen : DEFAULTS.bottomOpen,
    bottomHeight: clamp(raw.bottomHeight, LAYOUT_LIMITS.bottom),
    bottomTab: BOTTOM_TABS.includes(raw.bottomTab as BottomTab) ? (raw.bottomTab as BottomTab) : DEFAULTS.bottomTab,
    agentOpen: typeof raw.agentOpen === "boolean" ? raw.agentOpen : DEFAULTS.agentOpen,
    agentWidth: clamp(raw.agentWidth, LAYOUT_LIMITS.agent),
    zen: false,
  };
}

type LayoutStore = LayoutState & {
  /** Loads the layout saved for `project` (a `projectKey`), or the global layout. */
  hydrate: (project?: string | null) => void;
  update: (patch: Partial<LayoutState>) => void;
  /** Opens a side view, or closes the side panel when that view is already showing. */
  toggleSideView: (view: SideView) => void;
  showSideView: (view: SideView) => void;
  toggleSide: () => void;
  toggleBottom: (tab?: BottomTab) => void;
  toggleAgent: () => void;
  toggleZen: () => void;
};

function save(state: LayoutState) {
  const rest = {
    sideView: state.sideView,
    sideOpen: state.sideOpen,
    sideWidth: state.sideWidth,
    bottomOpen: state.bottomOpen,
    bottomHeight: state.bottomHeight,
    bottomTab: state.bottomTab,
    agentOpen: state.agentOpen,
    agentWidth: state.agentWidth,
  };
  writeState(KEY, rest);
  if (scope) writeState(scopedKey(scope), rest);
}

export const useLayout = create<LayoutStore>((set, get) => {
  const update = (patch: Partial<LayoutState>) => {
    set(patch);
    save(get());
  };
  return {
    ...DEFAULTS,
    hydrate: (project = null) => {
      scope = project;
      set({ ...savedLayout(project), zen: get().zen });
    },
    update,
    toggleSideView: (view) => {
      const { sideOpen, sideView, zen } = get();
      if (zen) {
        update({ zen: false, sideOpen: true, sideView: view });
        return;
      }
      update(sideOpen && sideView === view ? { sideOpen: false } : { sideOpen: true, sideView: view });
    },
    showSideView: (view) => update({ sideOpen: true, sideView: view, zen: false }),
    toggleSide: () => update({ sideOpen: !get().sideOpen, zen: false }),
    toggleBottom: (tab) => {
      const { bottomOpen, bottomTab } = get();
      if (tab && bottomOpen && bottomTab !== tab) {
        update({ bottomTab: tab, zen: false });
        return;
      }
      update({ bottomOpen: !bottomOpen, bottomTab: tab ?? bottomTab, zen: false });
    },
    toggleAgent: () => update({ agentOpen: !get().agentOpen, zen: false }),
    toggleZen: () => set({ zen: !get().zen }),
  };
});
