import { SettingsSwitch } from "./SettingsSwitch";
import { ThemeId, ColorMode, COLOR_MODE_OPTIONS, THEMES, resolveMode, THEME_STYLESHEET_NAME } from "@/lib/appearance";
import { cn } from "@/lib/cn";
import {
  MAX_EXPLORER_PADDING,
  MAX_EXPLORER_ROW_HEIGHT,
  MAX_EXPLORER_TEXT_SIZE,
  MIN_EXPLORER_PADDING,
  MIN_EXPLORER_ROW_HEIGHT,
  MIN_EXPLORER_TEXT_SIZE,
} from "@/lib/explorer-metrics";
import {
  MAX_PROJECT_BOTTOM_PADDING,
  MAX_PROJECTS_PADDING,
  MAX_PROJECTS_ROW_HEIGHT,
  MAX_PROJECTS_TEXT_SIZE,
  MIN_PROJECTS_PADDING,
  MIN_PROJECTS_ROW_HEIGHT,
  MIN_PROJECTS_TEXT_SIZE,
  type ProjectsMetrics,
} from "@/lib/projects-metrics";
import type { ExplorerMetrics } from "@/lib/explorer-metrics";
import {
  MAX_SEARCH_ROW_HEIGHT,
  MAX_SEARCH_SPACING,
  MAX_SEARCH_TEXT_SIZE,
  MIN_SEARCH_ROW_HEIGHT,
  MIN_SEARCH_SPACING,
  MIN_SEARCH_TEXT_SIZE,
  SearchMetrics,
} from "@/lib/search-metrics";
import { SKILLS_FONT_RANGE, SKILLS_ROW_RANGE, type SkillsMetrics } from "@/lib/skills-metrics";
import {
  MAX_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_LINE_HEIGHT,
  MIN_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_LINE_HEIGHT,
  TERMINAL_LINE_HEIGHT_STEP,
  TerminalMetrics,
} from "@/lib/terminal-metrics";
import {
  MAX_STATUS_BAR_GAP,
  MAX_STATUS_BAR_TEXT_SIZE,
  MIN_STATUS_BAR_GAP,
  MIN_STATUS_BAR_TEXT_SIZE,
  StatusBarMetrics,
} from "@/lib/status-bar-metrics";
import {
  CHAT_LINE_HEIGHT_STEP,
  CHAT_WIDTH_STEP,
  ChatMetrics,
  MAX_CHAT_LINE_HEIGHT,
  MAX_CHAT_MESSAGE_GAP,
  MAX_CHAT_TEXT_SIZE,
  MAX_CHAT_WIDTH,
  MIN_CHAT_LINE_HEIGHT,
  MIN_CHAT_MESSAGE_GAP,
  MIN_CHAT_TEXT_SIZE,
  MIN_CHAT_WIDTH,
} from "@/lib/chat-metrics";
import { folderColorMode, type TreeStyle } from "@/lib/tree-style";
import { MIN_ZOOM, MAX_ZOOM, ZOOM_STEP, MIN_BASE_FONT, MAX_BASE_FONT } from "@/lib/zoom";
import { FileCode2, FolderOpen, RotateCcw } from "lucide-react";
import { memo, type ReactNode } from "react";
import { Button } from "../Button";
import { Combobox } from "../Combobox";
import { NumberInput } from "../NumberInput";
import { ChangedMark, useChangedClass } from "./setting-changed";
import type { StatusBarTasksView } from "../../../../types/git";

type AppearanceSettingsProps = {
  busy: boolean;
  folder: string;
  /** `~/.ce-ade`, used when `folder` is blank. */
  defaultFolder: string;
  zoom: number;
  baseFont: number;
  theme: ThemeId;
  colorMode: ColorMode;
  toolbarLabels: boolean;
  iconOnlyTabs: boolean;
  tabStyle: import("../../../../types/git").TabStyle;
  onTabStyleChange: (patch: Partial<import("../../../../types/git").TabStyle>) => void;
  onIconOnlyTabsChange: (enabled: boolean) => void;
  treeStyle: TreeStyle;
  projects: ProjectsMetrics;
  explorer: ExplorerMetrics;
  search: SearchMetrics;
  skills: SkillsMetrics;
  terminal: TerminalMetrics;
  statusBar: StatusBarMetrics;
  statusBarTasksView: StatusBarTasksView;
  chat: ChatMetrics;
  error: string | null;
  onZoomChange: (zoom: number) => void;
  onBaseFontChange: (baseFont: number) => void;
  onThemeChange: (theme: ThemeId) => void;
  onColorModeChange: (colorMode: ColorMode) => void;
  onToolbarLabelsChange: (enabled: boolean) => void;
  onTreeStyleChange: (patch: Partial<TreeStyle>) => void;
  onProjectsChange: (patch: Partial<ProjectsMetrics>) => void;
  onExplorerChange: (patch: Partial<ExplorerMetrics>) => void;
  onSearchChange: (patch: Partial<SearchMetrics>) => void;
  onSkillsChange: (patch: Partial<SkillsMetrics>) => void;
  onTerminalChange: (patch: Partial<TerminalMetrics>) => void;
  onStatusBarChange: (patch: Partial<StatusBarMetrics>) => void;
  onStatusBarTasksViewChange: (view: StatusBarTasksView) => void;
  onChatChange: (patch: Partial<ChatMetrics>) => void;
  onApplyDensity: (preset: "compact" | "default" | "comfortable") => void;
  onResetDefaults: () => void;
  onOpenStylesheet: (path: string) => void;
  onRevealFolder: (folder: string) => void;
  onOpenEditorSettings: () => void;
  onSubmit: () => void;
};

export const AppearanceSettings = memo(function AppearanceSettings({
  busy,
  folder,
  defaultFolder,
  zoom,
  baseFont,
  theme,
  colorMode,
  toolbarLabels,
  iconOnlyTabs,
  tabStyle,
  onTabStyleChange,
  onIconOnlyTabsChange,
  treeStyle,
  projects,
  explorer,
  search,
  skills,
  terminal,
  statusBar,
  statusBarTasksView,
  chat,
  error,
  onZoomChange,
  onBaseFontChange,
  onThemeChange,
  onColorModeChange,
  onToolbarLabelsChange,
  onTreeStyleChange,
  onProjectsChange,
  onExplorerChange,
  onSearchChange,
  onSkillsChange,
  onTerminalChange,
  onStatusBarChange,
  onStatusBarTasksViewChange,
  onChatChange,
  onApplyDensity,
  onResetDefaults,
  onOpenStylesheet,
  onRevealFolder,
  onOpenEditorSettings,
  onSubmit,
}: AppearanceSettingsProps) {
  const activeFolder = folder.trim() || defaultFolder;
  const themeStylesheet = themeStylesheetPath(activeFolder);
  const tintMode = folderColorMode(treeStyle);
  const uniqueColors = tintMode === "background" ? treeStyle.folderColorBackgroundUnique : treeStyle.folderFontColorUnique;

  return (
    <>
      <form
        id="settings-panel-appearance"
        role="tabpanel"
        aria-labelledby="settings-tab-appearance"
        className="mt-4 flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <p id="appearance-settings-intro" className="text-sm leading-5 text-zinc-400">
          Text size, color mode, theme, the projects tree, the file explorer, search results, skills, agent chats, the terminal, and the status bar
          apply as you change them and are kept in ce-ade.json.
        </p>

        <SettingsSection
          id="appearance-settings-theme"
          title="Theme"
          hint="Color mode and theme apply as you change them and are kept in ce-ade.json."
        >
          <div id="app-settings-mode-block" className={useChangedClass("app-settings-mode-block")}>
            <label id="app-settings-mode-label" className="mb-1 flex items-center text-xs font-medium text-zinc-400">
              <ChangedMark id="app-settings-mode-block" />
              Color mode
            </label>
            <div id="app-settings-modes" className="flex overflow-hidden rounded-md border border-zinc-700" role="group" aria-labelledby="app-settings-mode-label">
              {COLOR_MODE_OPTIONS.map((option) => {
                const selected = colorMode === option.id;
                return (
                  <button
                    id={`app-settings-mode-${option.id}`}
                    key={option.id}
                    type="button"
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => onColorModeChange(option.id)}
                    className={cn(
                      "h-8 flex-1 text-sm disabled:opacity-50",
                      selected ? "bg-sky-600 text-white" : "bg-zinc-950 text-zinc-300 hover:bg-zinc-800",
                    )}
                  >
                    <span id={`app-settings-mode-${option.id}-label`}>{option.label}</span>
                  </button>
                );
              })}
            </div>
            <p id="app-settings-mode-hint" className="mt-1 text-xs text-zinc-500">
              Match system follows this computer's light or dark setting.
            </p>
          </div>

          <div id="app-settings-themes" className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-labelledby="appearance-settings-theme-heading">
            {THEMES.map((option) => {
              const selected = theme === option.id;
              const swatch = option.swatch[resolveMode(colorMode)];
              return (
                <button
                  id={`app-settings-theme-${option.id}`}
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={busy}
                  onClick={() => onThemeChange(option.id)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md border px-2.5 py-1.5 text-left text-sm disabled:opacity-50",
                    selected
                      ? "border-sky-500 bg-zinc-800 text-zinc-100"
                      : "border-zinc-700 bg-zinc-950 text-zinc-300 hover:bg-zinc-800",
                  )}
                >
                  <span
                    id={`app-settings-theme-${option.id}-swatch`}
                    className="relative h-7 w-10 shrink-0 overflow-hidden rounded border border-zinc-600"
                    style={{ background: swatch.background }}
                    aria-hidden="true"
                  >
                    <span
                      id={`app-settings-theme-${option.id}-swatch-surface`}
                      className="absolute right-1 bottom-1 h-2.5 w-4 rounded-sm"
                      style={{ background: swatch.surface }}
                    />
                    <span
                      id={`app-settings-theme-${option.id}-swatch-accent`}
                      className="absolute top-1 left-1 size-1.5 rounded-full"
                      style={{ background: swatch.accent }}
                    />
                    <span
                      id={`app-settings-theme-${option.id}-swatch-text`}
                      className="absolute top-0.5 right-1 text-[8px] leading-none font-semibold"
                      style={{ color: swatch.text }}
                    >
                      A
                    </span>
                  </span>
                  <span id={`app-settings-theme-${option.id}-label`}>{option.label}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <p id="app-settings-theme-css-hint" className="min-w-0 flex-1 text-xs leading-5 text-zinc-500">
              {themeStylesheet
                ? `${themeStylesheet} is created when missing and reloaded on focus.`
                : `ce-ade adds ${THEME_STYLESHEET_NAME} to the settings folder for custom color overrides.`}
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
              {themeStylesheet ? (
                <Button
                  id="appearance-settings-edit-css"
                  size="xs"
                  variant="outline"
                  type="button"
                  disabled={busy}
                  onClick={() => onOpenStylesheet(themeStylesheet)}
                >
                  <FileCode2 size={12} />
                  Edit {THEME_STYLESHEET_NAME}
                </Button>
              ) : null}
              {activeFolder ? (
                <Button
                  id="appearance-settings-reveal-folder"
                  size="xs"
                  variant="ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => onRevealFolder(activeFolder)}
                >
                  <FolderOpen size={12} />
                  Reveal folder
                </Button>
              ) : null}
            </div>
          </div>
        </SettingsSection>

        <SettingsSection
          id="appearance-settings"
          title="Scaling & Density"
          hint="Quickly switch UI density or fine-tune base font size and window zoom."
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-800/90 bg-zinc-900/40 px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs font-medium text-zinc-400">Density presets:</span>
              {(
                [
                  { id: "compact", label: "Compact" },
                  { id: "default", label: "Default" },
                  { id: "comfortable", label: "Comfortable" },
                ] as const
              ).map((preset) => (
                <Button
                  key={preset.id}
                  id={`appearance-density-${preset.id}`}
                  size="xs"
                  variant="outline"
                  type="button"
                  disabled={busy}
                  onClick={() => onApplyDensity(preset.id)}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
            <Button
              id="appearance-reset-defaults"
              size="xs"
              variant="ghost"
              type="button"
              disabled={busy}
              onClick={onResetDefaults}
            >
              <RotateCcw size={12} />
              Restore defaults
            </Button>
          </div>
          <div id="app-settings-base-font-block" className={useChangedClass("app-settings-base-font-block")}>
            <label id="app-settings-base-font-label" htmlFor="app-settings-base-font" className="mb-1 flex items-center text-xs font-medium text-zinc-400">
              <ChangedMark id="app-settings-base-font-block" />
              Base font size
            </label>
            <div id="app-settings-base-font-row" className="flex items-center gap-2">
              <NumberInput
                id="app-settings-base-font"
                value={baseFont}
                min={MIN_BASE_FONT}
                max={MAX_BASE_FONT}
                disabled={busy}
                onChange={onBaseFontChange}
                className="h-8 w-24 rounded-md border border-zinc-700 bg-zinc-950 px-2.5 text-sm text-zinc-100 outline-none focus:border-sky-500 disabled:opacity-50"
              />
              <span id="app-settings-base-font-unit" className="text-sm text-zinc-500">
                px
              </span>
            </div>
            <p id="app-settings-base-font-hint" className="mt-1 text-xs text-zinc-500">
              12 is the default. At 100% text size, this is the window font.
            </p>
          </div>
          <div id="app-settings-zoom-block" className={cn("mt-4", useChangedClass("app-settings-zoom-block"))}>
            <label id="app-settings-zoom-label" htmlFor="app-settings-zoom" className="mb-1 flex items-center text-xs font-medium text-zinc-400">
              <ChangedMark id="app-settings-zoom-block" />
              Text size
            </label>
            <div id="app-settings-zoom-row" className="flex items-center gap-3">
              <input
                id="app-settings-zoom"
                type="range"
                min={MIN_ZOOM}
                max={MAX_ZOOM}
                step={ZOOM_STEP}
                value={zoom}
                disabled={busy}
                aria-valuemin={MIN_ZOOM}
                aria-valuemax={MAX_ZOOM}
                aria-valuenow={zoom}
                onChange={(event) => onZoomChange(Number(event.target.value))}
                className="w-full accent-sky-500 disabled:opacity-50"
              />
              <span id="app-settings-zoom-value" className="w-12 shrink-0 text-right text-sm text-zinc-200 tabular-nums">
                {zoom}%
              </span>
            </div>
            <p id="app-settings-zoom-hint" className="mt-1 text-xs text-zinc-500">
              100% keeps the base size. Ctrl plus and Ctrl minus change this while you work. The window font is {Math.round((baseFont * zoom) / 100)}px at the current size.
            </p>
          </div>
        </SettingsSection>

        <SettingsSection
          id="appearance-settings-interface"
          title="Interface & Trees"
          hint="Customize toolbar labels, editor tabs, and folder tree indicators."
        >
          <div className="flex flex-col gap-3">
            <label
              id="appearance-settings-toolbar-labels-label"
              htmlFor="appearance-settings-toolbar-labels"
              className={cn("flex cursor-pointer items-start gap-2.5", useChangedClass("appearance-settings-toolbar-labels-label"))}
            >
              <ChangedMark id="appearance-settings-toolbar-labels-label" />
              <SettingsSwitch
                id="appearance-settings-toolbar-labels"
                checked={toolbarLabels}
                disabled={busy}
                onChange={(event) => onToolbarLabelsChange(event.target.checked)}
                className="mt-0.5"
              />
              <span>
                <span className="block text-sm text-zinc-100">Show toolbar button labels</span>
                <span className="block text-xs text-zinc-500">Display text captions alongside icons in the top toolbar.</span>
              </span>
            </label>

            <label
              id="appearance-settings-icon-only-tabs-label"
              htmlFor="appearance-settings-icon-only-tabs"
              className={cn("flex cursor-pointer items-start gap-2.5", useChangedClass("appearance-settings-icon-only-tabs-label"))}
            >
              <ChangedMark id="appearance-settings-icon-only-tabs-label" />
              <SettingsSwitch
                id="appearance-settings-icon-only-tabs"
                checked={iconOnlyTabs}
                disabled={busy || !tabStyle.showTitle}
                onChange={event => onIconOnlyTabsChange(event.target.checked)}
                className="mt-0.5"
              />
              <span id="appearance-settings-icon-only-tabs-copy">
                <span id="appearance-settings-icon-only-tabs-title" className="block text-sm text-zinc-100">Icon-only tabs</span>
                <span id="appearance-settings-icon-only-tabs-hint" className="block text-xs text-zinc-500">
                  Hide names on agent, browser, terminal, and Settings tabs. Hover to see the name.
                </span>
              </span>
            </label>

            <label
              id="appearance-settings-folder-indicator-label"
              htmlFor="appearance-settings-folder-indicator"
              className={cn("flex cursor-pointer items-start gap-2.5", useChangedClass("appearance-settings-folder-indicator-label"))}
            >
              <ChangedMark id="appearance-settings-folder-indicator-label" />
              <SettingsSwitch
                id="appearance-settings-folder-indicator"
                checked={treeStyle.folderIndicator}
                disabled={busy}
                onChange={(event) => onTreeStyleChange({ folderIndicator: event.target.checked })}
                className="mt-0.5"
              />
              <span>
                <span className="block text-sm text-zinc-100">Folder indent guides</span>
                <span className="block text-xs text-zinc-500">Draw vertical indent lines beside expanded folder children in project and explorer trees.</span>
              </span>
            </label>

            <div id="appearance-settings-folder-color-block" className={useChangedClass("appearance-settings-folder-color-block")}>
              <span className="mb-1.5 flex items-center text-xs font-medium text-zinc-400">
                <ChangedMark id="appearance-settings-folder-color-block" />
                Folder color tinting
              </span>
              <div className="flex overflow-hidden rounded-md border border-zinc-700" role="group" aria-label="Folder color tinting">
                {(
                  [
                    { id: "off", label: "Off" },
                    { id: "background", label: "Row background" },
                    { id: "font", label: "Folder name" },
                  ] as const
                ).map((opt) => {
                  const selected = (tintMode ?? "off") === opt.id;
                  return (
                    <button
                      key={opt.id}
                      id={`appearance-settings-folder-color-${opt.id}`}
                      type="button"
                      aria-pressed={selected}
                      disabled={busy}
                      onClick={() => {
                        if (opt.id === "off") {
                          onTreeStyleChange({ folderColorBackground: false, folderFontColor: false });
                        } else if (opt.id === "background") {
                          onTreeStyleChange({ folderColorBackground: true, folderFontColor: false });
                        } else {
                          onTreeStyleChange({ folderColorBackground: false, folderFontColor: true });
                        }
                      }}
                      className={cn(
                        "h-8 flex-1 text-xs transition-colors disabled:opacity-50",
                        selected ? "bg-sky-600 text-white" : "bg-zinc-950 text-zinc-300 hover:bg-zinc-800",
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {tintMode ? (
              <label
                id="appearance-settings-folder-unique-label"
                htmlFor="appearance-settings-folder-unique"
                className={cn("flex cursor-pointer items-start gap-2.5 pl-1", useChangedClass("appearance-settings-folder-unique-label"))}
              >
                <ChangedMark id="appearance-settings-folder-unique-label" />
                <SettingsSwitch
                  id="appearance-settings-folder-unique"
                  checked={uniqueColors}
                  disabled={busy}
                  onChange={(event) => {
                    const next = event.target.checked;
                    onTreeStyleChange(
                      tintMode === "background"
                        ? { folderColorBackgroundUnique: next }
                        : { folderFontColorUnique: next },
                    );
                  }}
                  className="mt-0.5"
                />
                <span>
                  <span className="block text-sm text-zinc-100">Unique color per top-level folder</span>
                  <span className="block text-xs text-zinc-500">Cycle through distinct folder palette colors instead of using the single accent color.</span>
                </span>
              </label>
            ) : null}
          </div>
        </SettingsSection>

        <SettingsSection id="appearance-settings-tabs" title="Tab style"
          hint="Customize editor and chat tabs. Move Width all the way left for automatic sizing. Vertical padding adds space above and below each tab’s content.">
          <MetricSlider id="tabs-width" label="Width" min={88} max={360} step={8}
            value={tabStyle.width || 88} unit="px" disabled={busy}
            displayValue={tabStyle.width ? undefined : "Auto"}
            onChange={width => onTabStyleChange({ width: width === 88 ? 0 : width })} />
          <label id="tabs-title-label" htmlFor="tabs-title"
            className={cn("flex items-center gap-2.5 text-sm text-zinc-100", useChangedClass("tabs-title-label"))}>
            <ChangedMark id="tabs-title-label" />
            <SettingsSwitch id="tabs-title" checked={tabStyle.showTitle} disabled={busy}
              onChange={event => onTabStyleChange({ showTitle: event.target.checked })} />
            Show title{iconOnlyTabs && " (except icon-only tabs)"}
          </label>
          <MetricSlider id="tabs-text-size" label="Text size" min={10} max={20}
            value={tabStyle.textSize} unit="px" disabled={busy || !tabStyle.showTitle}
            onChange={textSize => onTabStyleChange({ textSize })} />
          <MetricSlider id="tabs-padding" label="Horizontal padding" min={0} max={20}
            value={tabStyle.padding} unit="px" disabled={busy}
            onChange={padding => onTabStyleChange({ padding })} />
          <MetricSlider id="tabs-vertical-padding" label="Vertical padding" min={0} max={20}
            value={tabStyle.verticalPadding} unit="px" disabled={busy}
            onChange={verticalPadding => onTabStyleChange({ verticalPadding })} />
        </SettingsSection>

        <SettingsSection id="appearance-settings-editor" title="Editor">
          <p id="appearance-settings-editor-text" className="text-sm leading-5 text-zinc-400">
            Edit the Editor appearance settings in the{" "}
            <button
              id="appearance-settings-editor-link"
              type="button"
              disabled={busy}
              onClick={onOpenEditorSettings}
              className="text-sky-400 underline underline-offset-2 hover:text-sky-300 disabled:opacity-50"
            >
              Editor Settings
            </button>
            .
          </p>
        </SettingsSection>

        <SettingsSection
          id="appearance-settings-projects"
          title="Project Tree"
          hint="Adjust project rows and the space below each project and its children."
        >
          <MetricSlider
            id="projects-row-height"
            label="Row height"
            value={projects.rowHeight}
            min={MIN_PROJECTS_ROW_HEIGHT}
            max={MAX_PROJECTS_ROW_HEIGHT}
            unit="px"
            disabled={busy}
            onChange={(rowHeight) => onProjectsChange({ rowHeight })}
          />
          <MetricSlider
            id="projects-padding"
            label="Padding"
            value={projects.padding}
            min={MIN_PROJECTS_PADDING}
            max={MAX_PROJECTS_PADDING}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(padding) => onProjectsChange({ padding })}
          />
          <MetricSlider
            id="projects-text-size"
            label="Text size"
            value={projects.textSize}
            min={MIN_PROJECTS_TEXT_SIZE}
            max={MAX_PROJECTS_TEXT_SIZE}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(textSize) => onProjectsChange({ textSize })}
          />
          <MetricSlider
            id="projects-bottom-padding"
            label="Project Bottom Padding"
            value={projects.bottomPadding}
            min={0}
            max={MAX_PROJECT_BOTTOM_PADDING}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(bottomPadding) => onProjectsChange({ bottomPadding })}
          />
        </SettingsSection>
        <SettingsSection
          id="appearance-settings-explorer"
          title="Explorer Tree"
          hint="Adjust file and folder rows in the sidebar and context menus."
        >
          <MetricSlider
            id="explorer-row-height"
            label="Row height"
            value={explorer.rowHeight}
            min={MIN_EXPLORER_ROW_HEIGHT}
            max={MAX_EXPLORER_ROW_HEIGHT}
            unit="px"
            disabled={busy}
            onChange={(rowHeight) => onExplorerChange({ rowHeight })}
          />
          <MetricSlider
            id="explorer-padding"
            label="Padding"
            value={explorer.padding}
            min={MIN_EXPLORER_PADDING}
            max={MAX_EXPLORER_PADDING}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(padding) => onExplorerChange({ padding })}
          />
          <MetricSlider
            id="explorer-text-size"
            label="Text size"
            value={explorer.textSize}
            min={MIN_EXPLORER_TEXT_SIZE}
            max={MAX_EXPLORER_TEXT_SIZE}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(textSize) => onExplorerChange({ textSize })}
          />
        </SettingsSection>

        <SettingsSection
          id="appearance-settings-search"
          title="Search and Command Palette"
          hint="Text size, spacing, and row height apply to search results and the command palette as you change them."
        >
          <MetricSlider
            id="search-text-size"
            label="Text size"
            value={search.textSize}
            min={MIN_SEARCH_TEXT_SIZE}
            max={MAX_SEARCH_TEXT_SIZE}
            unit="px"
            disabled={busy}
            onChange={(textSize) => onSearchChange({ textSize })}
          />
          <MetricSlider
            id="search-spacing"
            label="Spacing"
            value={search.spacing}
            min={MIN_SEARCH_SPACING}
            max={MAX_SEARCH_SPACING}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(spacing) => onSearchChange({ spacing })}
          />
          <MetricSlider
            id="search-row-height"
            label="Row height"
            value={search.rowHeight}
            min={MIN_SEARCH_ROW_HEIGHT}
            max={MAX_SEARCH_ROW_HEIGHT}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(rowHeight) => onSearchChange({ rowHeight })}
          />
        </SettingsSection>

        <SettingsSection
          id="appearance-settings-skills"
          title="Skills"
          hint="Row height includes the description. Rows shrink when descriptions are hidden and grow to fit larger text."
        >
          <MetricSlider
            id="skills-row-height"
            label="Row height"
            value={skills.rowHeight}
            {...SKILLS_ROW_RANGE}
            unit="px"
            disabled={busy}
            onChange={(rowHeight) => onSkillsChange({ rowHeight })}
          />
          <MetricSlider
            id="skills-header-size"
            label="Header font size"
            value={skills.headerSize}
            {...SKILLS_FONT_RANGE}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(headerSize) => onSkillsChange({ headerSize })}
          />
          <MetricSlider
            id="skills-description-size"
            label="Description font size"
            value={skills.descriptionSize}
            {...SKILLS_FONT_RANGE}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(descriptionSize) => onSkillsChange({ descriptionSize })}
          />
        </SettingsSection>

        <SettingsSection
          id="appearance-settings-chat"
          title="Chat"
          hint="Text size, line spacing, the space between messages, and the column width apply to agent chats as you change them."
        >
          <MetricSlider
            id="chat-text-size"
            label="Text size"
            value={chat.textSize}
            min={MIN_CHAT_TEXT_SIZE}
            max={MAX_CHAT_TEXT_SIZE}
            unit="px"
            disabled={busy}
            onChange={(textSize) => onChatChange({ textSize })}
          />
          <MetricSlider
            id="chat-line-height"
            label="Line spacing"
            value={chat.lineHeight}
            min={MIN_CHAT_LINE_HEIGHT}
            max={MAX_CHAT_LINE_HEIGHT}
            step={CHAT_LINE_HEIGHT_STEP}
            unit="%"
            disabled={busy}
            className="mt-4"
            onChange={(lineHeight) => onChatChange({ lineHeight })}
          />
          <MetricSlider
            id="chat-message-gap"
            label="Message spacing"
            value={chat.messageGap}
            min={MIN_CHAT_MESSAGE_GAP}
            max={MAX_CHAT_MESSAGE_GAP}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(messageGap) => onChatChange({ messageGap })}
          />
          <MetricSlider
            id="chat-width"
            label="Column width"
            value={chat.width}
            min={MIN_CHAT_WIDTH}
            max={MAX_CHAT_WIDTH}
            step={CHAT_WIDTH_STEP}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(width) => onChatChange({ width })}
          />
        </SettingsSection>

        <SettingsSection
          id="appearance-settings-terminal"
          title="Terminal"
          hint="Text size and line spacing apply to open terminals as you change them."
        >
          <MetricSlider
            id="terminal-font-size"
            label="Text size"
            value={terminal.fontSize}
            min={MIN_TERMINAL_FONT_SIZE}
            max={MAX_TERMINAL_FONT_SIZE}
            unit="px"
            disabled={busy}
            onChange={(fontSize) => onTerminalChange({ fontSize })}
          />
          <MetricSlider
            id="terminal-line-height"
            label="Line spacing"
            value={terminal.lineHeight}
            min={MIN_TERMINAL_LINE_HEIGHT}
            max={MAX_TERMINAL_LINE_HEIGHT}
            step={TERMINAL_LINE_HEIGHT_STEP}
            unit="%"
            disabled={busy}
            className="mt-4"
            onChange={(lineHeight) => onTerminalChange({ lineHeight })}
          />
        </SettingsSection>

        <SettingsSection
          id="appearance-settings-status-bar"
          title="Status bar"
          hint="Text size and the space between groups apply to the bar along the bottom of the window as you change them."
        >
          <MetricSlider
            id="status-bar-text-size"
            label="Text size"
            value={statusBar.textSize}
            min={MIN_STATUS_BAR_TEXT_SIZE}
            max={MAX_STATUS_BAR_TEXT_SIZE}
            unit="px"
            disabled={busy}
            onChange={(textSize) => onStatusBarChange({ textSize })}
          />
          <MetricSlider
            id="status-bar-group-gap"
            label="Group gap"
            value={statusBar.groupGap}
            min={MIN_STATUS_BAR_GAP}
            max={MAX_STATUS_BAR_GAP}
            unit="px"
            disabled={busy}
            className="mt-4"
            onChange={(groupGap) => onStatusBarChange({ groupGap })}
          />
          <div id="appearance-settings-status-bar-tasks" className="mt-4 border-t border-zinc-800 pt-3">
            <h4
              id="appearance-settings-status-bar-tasks-heading"
              className="flex items-center text-[11px] font-semibold tracking-wide text-zinc-400 uppercase"
            >
              Tasks
            </h4>
            <p id="appearance-settings-status-bar-tasks-hint" className="mt-1 text-xs leading-5 text-zinc-500">
              Choose how project tasks appear on the status bar and adjust the spacing between task items.
            </p>
            <div id="status-bar-tasks-view-field" className={cn("mt-3", useChangedClass("status-bar-tasks-view-field"))}>
              <label
                id="status-bar-tasks-view-label"
                htmlFor="status-bar-tasks-view"
                className="mb-1 flex items-center text-xs font-medium text-zinc-400"
              >
                <ChangedMark id="status-bar-tasks-view-field" />
                Tasks view
              </label>
              <Combobox
                id="status-bar-tasks-view"
                size="default"
                value={statusBarTasksView}
                disabled={busy}
                aria-labelledby="status-bar-tasks-view-label"
                onValueChange={(value) => onStatusBarTasksViewChange(value === "popover" ? "popover" : "all")}
                className="h-8 w-full max-w-xs"
              >
                <option id="status-bar-tasks-view-all" value="all">
                  Show All
                </option>
                <option id="status-bar-tasks-view-popover" value="popover">
                  Popover
                </option>
              </Combobox>
              <p id="status-bar-tasks-view-hint" className="mt-1 text-xs text-zinc-500">
                {statusBarTasksView === "popover"
                  ? "Show a Tasks button on the status bar with a popover listing all tasks."
                  : "Show task buttons directly across the status bar."}
              </p>
            </div>
            <MetricSlider
              id="status-bar-task-gap"
              label="Task gap"
              value={statusBar.taskGap}
              min={MIN_STATUS_BAR_GAP}
              max={MAX_STATUS_BAR_GAP}
              unit="px"
              disabled={busy}
              className="mt-4"
              onChange={(taskGap) => onStatusBarChange({ taskGap })}
            />
          </div>
        </SettingsSection>
      </form>
      {error ? (
        <p id="appearance-settings-error" className="mt-3 text-sm text-red-400" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
});

function MetricSlider({
  displayValue,
  id,
  label,
  value,
  min,
  max,
  unit,
  step = 1,
  disabled,
  className,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  displayValue?: string;
  step?: number;
  disabled: boolean;
  className?: string;
  onChange: (value: number) => void;
}) {
  const changedClass = useChangedClass(`${id}-block`);
  return (
    <div id={`${id}-block`} className={cn(changedClass, className)}>
      <label id={`${id}-label`} htmlFor={id} className="mb-1 flex items-center text-xs font-medium text-zinc-400">
        <ChangedMark id={`${id}-block`} />
        {label}
      </label>
      <div id={`${id}-row`} className="flex items-center gap-3">
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={displayValue}
          onChange={(event) => onChange(Number(event.target.value))}
          className="w-full accent-sky-500 disabled:opacity-50"
        />
        <span id={`${id}-value`} className="w-16 shrink-0 text-right text-sm text-zinc-200 tabular-nums">
          {displayValue ?? `${value}${unit}`}
        </span>
      </div>
    </div>
  );
}

function SettingsSection({ id, title, hint, children }: { id: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section id={id} className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
      <h3 id={`${id}-heading`} className="flex items-center text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">
        <ChangedMark id={id} />
        {title}
      </h3>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1 text-xs leading-5 text-zinc-500">
          {hint}
        </p>
      ) : null}
      <div id={`${id}-body`} className="mt-3">
        {children}
      </div>
    </section>
  );
}

function themeStylesheetPath(folder: string) {
  const trimmed = folder.trim().replace(/[\\/]+$/, "");
  if (!trimmed) {
    return "";
  }
  const separator = trimmed.includes("/") && !trimmed.includes("\\") ? "/" : "\\";
  return `${trimmed}${separator}${THEME_STYLESHEET_NAME}`;
}
