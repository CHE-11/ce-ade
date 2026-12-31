import { COLOR_MODE_OPTIONS, THEMES } from "@/lib/appearance";
import { cn } from "@/lib/cn";
import type { ReactNode } from "react";


type SettingsTabId = "app" | "appearance" | "git";

const PROMPT_SLOTS = 3;

export function SettingsSkeleton({ tab }: { tab: SettingsTabId }) {
  if (tab === "appearance") {
    return <AppearanceSkeleton />;
  }
  if (tab === "git") {
    return <GitSkeleton />;
  }
  return <AppSkeleton />;
}

function AppSkeleton() {
  return (
    <SkeletonPanel id="settings-panel-app" labelledBy="settings-tab-app" className="mt-4 flex flex-col gap-3">
      <TextSkeleton
        id="settings-skeleton-app-intro"
        text="Choose one folder for settings, skills, plugins and conversations."
        textClassName="text-sm leading-5"
      />

      <section id="settings-skeleton-app-application" className="flex min-w-0 items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-2">
        <Bone id="settings-skeleton-app-exe-label" className="h-3 w-24 shrink-0" />
        <Bone id="settings-skeleton-app-exe" className="h-3 min-w-0 flex-1" />
        <Bone id="settings-skeleton-app-exe-reveal" className="h-7 w-28 shrink-0" />
      </section>

      <SkeletonSection
        id="settings-skeleton-app-location"
        title="App Config"
        hint="Workspace state and temporary files stay on this computer."
      >
        <LineBone id="settings-skeleton-app-folder-label" text="Folder" className="mb-1" textClassName="text-xs" width="w-12" />
        <div id="settings-skeleton-app-folder-row" className="flex items-center gap-2">
          <div
            id="settings-skeleton-app-folder-field"
            className="flex h-8 min-w-0 flex-1 items-center rounded-md border border-zinc-700 bg-zinc-950 pr-1 pl-3"
          >
            <Bone id="settings-skeleton-app-folder-input" className="h-3 min-w-0 flex-1" />
            <Bone id="settings-skeleton-app-clear" className="ml-2 h-6 w-16 shrink-0" />
          </div>
          <Bone id="settings-skeleton-app-browse" className="h-8 w-16 shrink-0" />
        </div>
        <LineBone
          id="settings-skeleton-app-folder-file"
          text="Settings file: ~/.ce-ade/ce-ade.json"
          className="mt-2"
          textClassName="truncate font-mono text-xs"
          width="w-2/3"
        />
      </SkeletonSection>
    </SkeletonPanel>
  );
}

function AppearanceSkeleton() {
  return (
    <SkeletonPanel id="settings-panel-appearance" labelledBy="settings-tab-appearance" className="mt-4 flex flex-col gap-3">
      <TextSkeleton
        id="settings-skeleton-appearance-intro"
        text="Text size, color mode, theme, the projects tree, the file explorer, search results, agent chats, the terminal, and the status bar apply as you change them and are kept in ce-ade.json."
        textClassName="text-sm leading-5"
      />
      <SkeletonSection
        id="settings-skeleton-appearance-theme"
        title="Theme"
        hint="Color mode and theme apply as you change them and are kept in ce-ade.json."
      >
        <div id="settings-skeleton-app-mode-block">
          <LineBone id="settings-skeleton-app-mode-label" text="Color mode" className="mb-1" textClassName="text-xs" width="w-20" />
          <div id="settings-skeleton-app-modes" className="flex overflow-hidden rounded-md border border-zinc-700">
            {COLOR_MODE_OPTIONS.map((option) => (
              <Bone id={`settings-skeleton-app-mode-${option.id}`} key={option.id} className="h-8 flex-1 rounded-none" />
            ))}
          </div>
          <TextSkeleton
            id="settings-skeleton-app-mode-hint"
            text="Match system follows this computer's light or dark setting."
            className="mt-1"
            textClassName="text-xs"
          />
        </div>
        <div id="settings-skeleton-app-themes" className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {THEMES.map((theme) => (
            <div
              id={`settings-skeleton-app-theme-${theme.id}`}
              key={theme.id}
              className="flex items-center gap-2.5 rounded-md border border-zinc-700 px-2.5 py-1.5"
            >
              <Bone id={`settings-skeleton-app-theme-${theme.id}-swatch`} className="h-7 w-10 shrink-0" />
              <Bone id={`settings-skeleton-app-theme-${theme.id}-label`} className="h-4 w-16" />
            </div>
          ))}
        </div>
        <TextSkeleton
          id="settings-skeleton-app-theme-hint"
          text="Choose a settings folder and ce-ade will add ce-ade.css there, with the color overrides commented out."
          className="mt-2"
          textClassName="text-xs leading-5"
        />
      </SkeletonSection>
      <SkeletonSection
        id="settings-skeleton-appearance"
        title="Appearance"
        hint="The base size is what fonts start from. Text size scales the whole app from that size."
      >
        <LineBone id="settings-skeleton-app-base-font-label" text="Base font size" className="mb-1" textClassName="text-xs" width="w-24" />
        <div id="settings-skeleton-app-base-font-row" className="flex items-center gap-2">
          <Bone id="settings-skeleton-app-base-font" className="h-8 w-24 rounded-md" />
          <LineBone id="settings-skeleton-app-base-font-unit" text="px" textClassName="text-sm" width="w-4" />
        </div>
        <LineBone id="settings-skeleton-app-zoom-label" text="Text size" className="mt-4 mb-1" textClassName="text-xs" width="w-16" />
        <div id="settings-skeleton-app-zoom-row" className="flex items-center gap-3">
          <div id="settings-skeleton-app-zoom" className="relative min-w-0 flex-1">
            <input id="settings-skeleton-app-zoom-spacer" type="range" tabIndex={-1} aria-hidden="true" className="invisible w-full" />
            <Bone id="settings-skeleton-app-zoom-track" className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full" />
          </div>
          <LineBone
            id="settings-skeleton-app-zoom-value"
            text="100%"
            className="w-12 shrink-0"
            textClassName="text-right text-sm tabular-nums"
            width="w-full"
          />
        </div>
        <TextSkeleton
          id="settings-skeleton-app-zoom-hint"
          text="Ctrl plus and Ctrl minus change this while you work. The status bar shows the current size."
          className="mt-1"
          textClassName="text-xs"
        />
      </SkeletonSection>
      <SkeletonSection id="settings-skeleton-appearance-editor" title="Editor">
        <TextSkeleton
          id="settings-skeleton-appearance-editor-text"
          text="Edit the Editor appearance settings in the Editor Settings."
          textClassName="text-sm leading-5"
        />
      </SkeletonSection>
      <SkeletonSection
        id="settings-skeleton-projects"
        title="Project Tree"
        hint="Adjust project rows and the space below each project and its children."
      >
        <SliderBone id="settings-skeleton-projects-row-height" label="Row height" />
        <SliderBone id="settings-skeleton-projects-padding" label="Padding" className="mt-4" />
        <SliderBone id="settings-skeleton-projects-text-size" label="Text size" className="mt-4" />
        <SliderBone id="settings-skeleton-projects-bottom-padding" label="Project Bottom Padding" className="mt-4" />
      </SkeletonSection>
      <SkeletonSection
        id="settings-skeleton-explorer"
        title="Explorer Tree"
        hint="Adjust file and folder rows in the sidebar and context menus."
      >
        <SliderBone id="settings-skeleton-explorer-row-height" label="Row height" />
        <SliderBone id="settings-skeleton-explorer-padding" label="Padding" className="mt-4" />
        <SliderBone id="settings-skeleton-explorer-text-size" label="Text size" className="mt-4" />
      </SkeletonSection>
      <SkeletonSection
        id="settings-skeleton-search"
        title="Search"
        hint="Text size, spacing, and row height apply to search results as you change them."
      >
        <SliderBone id="settings-skeleton-search-text-size" label="Text size" />
        <SliderBone id="settings-skeleton-search-spacing" label="Spacing" className="mt-4" />
        <SliderBone id="settings-skeleton-search-row-height" label="Row height" className="mt-4" />
      </SkeletonSection>
      <SkeletonSection
        id="settings-skeleton-skills"
        title="Skills"
        hint="Row height includes the description. Rows shrink when descriptions are hidden and grow to fit larger text."
      >
        <SliderBone id="settings-skeleton-skills-row-height" label="Row height" />
        <SliderBone id="settings-skeleton-skills-header-size" label="Header font size" className="mt-4" />
        <SliderBone id="settings-skeleton-skills-description-size" label="Description font size" className="mt-4" />
      </SkeletonSection>
      <SkeletonSection
        id="settings-skeleton-chat"
        title="Chat"
        hint="Text size, line spacing, the space between messages, and the column width apply to agent chats as you change them."
      >
        <SliderBone id="settings-skeleton-chat-text-size" label="Text size" />
        <SliderBone id="settings-skeleton-chat-line-height" label="Line spacing" className="mt-4" />
        <SliderBone id="settings-skeleton-chat-message-gap" label="Message spacing" className="mt-4" />
        <SliderBone id="settings-skeleton-chat-width" label="Column width" className="mt-4" />
      </SkeletonSection>
      <SkeletonSection
        id="settings-skeleton-terminal"
        title="Terminal"
        hint="Text size and line spacing apply to open terminals as you change them."
      >
        <SliderBone id="settings-skeleton-terminal-font-size" label="Text size" />
        <SliderBone id="settings-skeleton-terminal-line-height" label="Line spacing" className="mt-4" />
      </SkeletonSection>
      <SkeletonSection
        id="settings-skeleton-status-bar"
        title="Status bar"
        hint="Text size and the space between groups apply to the bar along the bottom of the window as you change them."
      >
        <SliderBone id="settings-skeleton-status-bar-text-size" label="Text size" />
        <SliderBone id="settings-skeleton-status-bar-group-gap" label="Group gap" className="mt-4" />
        <div id="settings-skeleton-status-bar-tasks" className="mt-4 border-t border-zinc-800 pt-3">
          <LineBone id="settings-skeleton-status-bar-tasks-heading" text="Tasks" textClassName="text-[11px]" width="w-14" />
          <LineBone id="settings-skeleton-status-bar-tasks-view-label" text="Tasks view" className="mt-3 mb-1" textClassName="text-xs" width="w-20" />
          <SelectSkeleton id="settings-skeleton-status-bar-tasks-view" />
          <SliderBone id="settings-skeleton-status-bar-task-gap" label="Task gap" className="mt-4" />
        </div>
      </SkeletonSection>
    </SkeletonPanel>
  );
}

function SliderBone({ id, label, className }: { id: string; label: string; className?: string }) {
  return (
    <div id={`${id}-block`} className={className}>
      <LineBone id={`${id}-label`} text={label} className="mb-1" textClassName="text-xs" width="w-20" />
      <div id={`${id}-row`} className="flex items-center gap-3">
        <div id={`${id}-track-wrap`} className="relative min-w-0 flex-1">
          <input id={`${id}-spacer`} type="range" tabIndex={-1} aria-hidden="true" className="invisible w-full" />
          <Bone id={`${id}-track`} className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full" />
        </div>
        <LineBone id={`${id}-value`} text="22px" textClassName="text-sm" width="w-12" />
      </div>
    </div>
  );
}

function GitSkeleton() {
  return (
    <SkeletonPanel id="settings-panel-git" labelledBy="settings-tab-git">
      <TextSkeleton
        id="settings-skeleton-git-intro"
        text="Sign in to GitHub for pull and push, and set the name and email Git writes on new commits."
        className="mt-4"
        textClassName="text-sm"
      />

      <section id="settings-skeleton-git-account" className="mt-4">
        <LineBone id="settings-skeleton-git-account-heading" text="Account" textClassName="text-xs" width="w-16" />
        <TextSkeleton
          id="settings-skeleton-git-account-status"
          text="Sign in to store a GitHub account and set Git Credential Manager as Git's credential helper."
          className="mt-2"
          textClassName="text-sm"
        />
        <LineBone id="settings-skeleton-git-username-label" text="GitHub username" className="mt-3 mb-1" textClassName="text-xs" width="w-32" />
        <ControlSkeleton id="settings-skeleton-git-username" />
        <TextSkeleton
          id="settings-skeleton-git-username-hint"
          text="Leave this blank to use the GitHub account already open in the browser."
          className="mt-1"
          textClassName="text-xs"
        />
        <Bone id="settings-skeleton-git-sign-in" className="mt-3 h-8 w-40" />
      </section>

      <section id="settings-skeleton-git-commits" className="mt-5">
        <LineBone id="settings-skeleton-git-commits-heading" text="Commits" textClassName="text-xs" width="w-16" />
        <LineBone id="settings-skeleton-git-name-label" text="Name" className="mt-3 mb-1" textClassName="text-xs" width="w-12" />
        <ControlSkeleton id="settings-skeleton-git-name" />
        <LineBone id="settings-skeleton-git-email-label" text="Email" className="mt-3 mb-1" textClassName="text-xs" width="w-12" />
        <ControlSkeleton id="settings-skeleton-git-email" />
        <TextSkeleton
          id="settings-skeleton-git-identity-hint"
          text="Stored in your global Git config. A repository can keep its own user.name and user.email."
          className="mt-1"
          textClassName="text-xs"
        />
      </section>

      <section id="settings-skeleton-git-defaults" className="mt-5">
        <LineBone id="settings-skeleton-git-defaults-heading" text="Defaults" textClassName="text-xs" width="w-16" />
        <LineBone id="settings-skeleton-git-branch-label" text="Default branch" className="mt-3 mb-1" textClassName="text-xs" width="w-28" />
        <ControlSkeleton id="settings-skeleton-git-branch" />
        <TextSkeleton
          id="settings-skeleton-git-branch-hint"
          text="Used when Git creates a repository. Leave this blank to keep Git's default. Pull still follows each repository's own default branch."
          className="mt-1"
          textClassName="text-xs"
        />
        <LineBone id="settings-skeleton-git-line-ending-label" text="Line endings" className="mt-3 mb-1" textClassName="text-xs" width="w-24" />
        <SelectSkeleton id="settings-skeleton-git-line-ending" />
        <TextSkeleton
          id="settings-skeleton-git-line-ending-hint"
          text="Stored in your global Git config as core.autocrlf."
          className="mt-1"
          textClassName="text-xs"
        />
      </section>

      <section id="settings-skeleton-git-ai" className="mt-5">
        <LineBone id="settings-skeleton-git-ai-heading" text="AI commits" textClassName="text-xs" width="w-20" />
        <LineBone id="settings-skeleton-git-ai-agent-label" text="Agent" className="mt-3 mb-1" textClassName="text-xs" width="w-12" />
        <SelectSkeleton id="settings-skeleton-git-ai-agent" />
        <TextSkeleton
          id="settings-skeleton-git-ai-hint"
          text="Commit messages and pull request text are written by this agent. Its model and thinking level come from Agent settings."
          className="mt-1"
          textClassName="text-xs"
        />
        <div id="settings-skeleton-ai-prompts" className="mt-4">
          <LineBone id="settings-skeleton-ai-prompts-label" text="AI prompts" className="mb-1" textClassName="text-xs" width="w-20" />
          <div id="settings-skeleton-ai-prompt-tabs" className="flex overflow-hidden rounded-md border border-zinc-700">
            {Array.from({ length: PROMPT_SLOTS }, (_, index) => (
              <Bone id={`settings-skeleton-ai-prompt-tab-${index + 1}`} key={index} className="h-8 flex-1 rounded-none" />
            ))}
          </div>
          <TextareaSkeleton id="settings-skeleton-ai-prompt" rows={5} className="mt-2" />
        </div>
      </section>
    </SkeletonPanel>
  );
}

function SkeletonPanel({
  id,
  labelledBy,
  className,
  children,
}: {
  id: string;
  labelledBy: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div id={id} role="tabpanel" aria-labelledby={labelledBy} aria-busy="true" className={cn("pointer-events-none", className)}>
      <p id="settings-tab-skeleton-status" className="sr-only" role="status">
        Loading settings
      </p>
      {children}
    </div>
  );
}

function SkeletonSection({ id, title, hint, children }: { id: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section id={id} className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-3 py-3">
      <LineBone id={`${id}-heading`} text={title} textClassName="text-[11px] font-semibold tracking-wide uppercase" width="w-28" />
      {hint ? <TextSkeleton id={`${id}-hint`} text={hint} className="mt-1" textClassName="text-xs leading-5" /> : null}
      <div id={`${id}-body`} className="mt-3">
        {children}
      </div>
    </section>
  );
}

function TextSkeleton({
  id,
  text,
  className,
  textClassName,
}: {
  id: string;
  text: string;
  className?: string;
  textClassName: string;
}) {
  return (
    <div id={id} className={cn("relative", className)}>
      <p id={`${id}-spacer`} aria-hidden="true" className={cn("invisible", textClassName)}>
        {text}
      </p>
      <div id={`${id}-fill`} aria-hidden="true" className={cn("settings-skeleton-lines absolute inset-0", textClassName)} />
    </div>
  );
}

function LineBone({
  id,
  text,
  className,
  textClassName,
  width,
}: {
  id: string;
  text: string;
  className?: string;
  textClassName: string;
  width: string;
}) {
  return (
    <div id={id} className={cn("relative", className)}>
      <p id={`${id}-spacer`} aria-hidden="true" className={cn("invisible", textClassName)}>
        {text}
      </p>
      <Bone id={`${id}-fill`} className={cn("absolute inset-y-0 left-0", width)} />
    </div>
  );
}

function ControlSkeleton({ id, className }: { id: string; className?: string }) {
  return (
    <div id={id} className={cn("relative", className)}>
      <input
        id={`${id}-spacer`}
        readOnly
        tabIndex={-1}
        aria-hidden="true"
        className="invisible w-full rounded-md border border-zinc-700 px-3 py-2 text-sm"
      />
      <Bone id={`${id}-fill`} className="absolute inset-0" />
    </div>
  );
}

function SelectSkeleton({ id }: { id: string }) {
  return (
    <div id={id} className="relative">
      <div id={`${id}-spacer`} aria-hidden="true" className="h-9 w-full" />
      <Bone id={`${id}-fill`} className="absolute inset-0" />
    </div>
  );
}

function TextareaSkeleton({ id, rows, mono = false, className }: { id: string; rows: number; mono?: boolean; className?: string }) {
  return (
    <div id={id} className={cn("relative", className)}>
      <textarea
        id={`${id}-spacer`}
        readOnly
        tabIndex={-1}
        rows={rows}
        aria-hidden="true"
        className={cn("invisible w-full resize-none rounded-md border border-zinc-700 px-3 py-2 text-sm", mono && "font-mono")}
      />
      <Bone id={`${id}-fill`} className="absolute inset-0" />
    </div>
  );
}

function Bone({ id, className }: { id: string; className?: string }) {
  return <div id={id} aria-hidden="true" className={cn("settings-skeleton-bone rounded-md", className)} />;
}
