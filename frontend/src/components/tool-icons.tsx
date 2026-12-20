import { Route, Smartphone } from "lucide-react";
import { Activity, SquareTerminal, Bug, ChartNoAxesColumn, Files, Folders, GitBranch, History, Puzzle, Library, ListTodo, MessageSquare, Search, type LucideIcon } from "lucide-react";
import type { ToolId } from "../lib/stores/layout";

export const TOOL_ICONS: Record<ToolId, LucideIcon> = {
  projects: Folders,
  explorer: Files,
  search: Search,
  scm: GitBranch,
  tasks: ListTodo,
  skills: Library,
  plugins: Puzzle,
  aichat: MessageSquare,
  history: History,
  chatstats: ChartNoAxesColumn,
  commands: SquareTerminal,
  acpx: Bug,
  companion: Smartphone,
  usage: Activity,
  endpointer: Route,
};
