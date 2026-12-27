import { CircleAlert, Logs, PanelRightOpen, CircleDot, GitPullRequest, Route, QrCode } from "lucide-react";
import { Boxes, Gauge, SquareTerminal, Files, Folders, GitBranch, History, Puzzle, Library, ListTodo, Search, Workflow, type LucideIcon } from "lucide-react";
import type { ToolId } from "../lib/stores/layout";

export const TOOL_ICONS: Record<ToolId, LucideIcon> = {
  terminal: SquareTerminal,
  errors: CircleAlert,
  logs: Logs,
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
  connect: QrCode,
  usage: Gauge,
  models: Boxes,
  modes: Workflow,
  endpointer: Route,
};
import { Network as GraphIcon } from "lucide-react";
