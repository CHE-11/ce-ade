import { Bot, CircleAlert, Focus, Sparkles, PanelRightOpen, CircleDot, GitPullRequest, Route, Smartphone } from "lucide-react";
import { Activity, SquareTerminal, Bug, ChartNoAxesColumn, Files, Folders, GitBranch, History, Puzzle, Library, ListTodo, Search, type LucideIcon } from "lucide-react";
import type { ToolId } from "../lib/stores/layout";

export const TOOL_ICONS: Record<ToolId, LucideIcon> = {
  terminal: SquareTerminal,
  errors: CircleAlert,
  agent: Bot,
  completion: Sparkles,
  focus: Focus,
  projects: Folders,
  explorer: Files,
  search: Search,
  scm: GitBranch,
  pullRequests: GitPullRequest,
  issues: CircleDot,
  tasks: ListTodo,
  skills: Library,
  plugins: Puzzle,
  history: History,
  sidekick: PanelRightOpen,
  chatstats: ChartNoAxesColumn,
  commands: SquareTerminal,
  acpx: Bug,
  companion: Smartphone,
  usage: Activity,
  endpointer: Route,
};
