import { Bot, CircleAlert, Focus, Sparkles, PanelRightOpen, CircleDot, GitPullRequest, Route, QrCode, Smartphone } from "lucide-react";
import { Activity, SquareTerminal, Bug, Files, Folders, GitBranch, History, Puzzle, Library, ListTodo, Search, type LucideIcon } from "lucide-react";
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
  codeGraph: GraphIcon,
  scm: GitBranch,
  pullRequests: GitPullRequest,
  issues: CircleDot,
  tasks: ListTodo,
  skills: Library,
  plugins: Puzzle,
  history: History,
  sidekick: PanelRightOpen,
  acpx: Bug,
  companion: Smartphone,
  connect: QrCode,
  usage: Activity,
  endpointer: Route,
};
import { Network as GraphIcon } from "lucide-react";
