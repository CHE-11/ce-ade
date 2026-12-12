import { Activity, Bug, ChartNoAxesColumn, Files, Folders, GitBranch, History, Library, ListTodo, MessageSquare, Search, type LucideIcon } from "lucide-react";
import type { ToolId } from "../../lib/stores/layout";

export const TOOL_ICONS: Record<ToolId, LucideIcon> = {
  projects: Folders,
  explorer: Files,
  search: Search,
  scm: GitBranch,
  tasks: ListTodo,
  skills: Library,
  aichat: MessageSquare,
  history: History,
  chatstats: ChartNoAxesColumn,
  acpx: Bug,
  usage: Activity,
};
