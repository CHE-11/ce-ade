import type { Skill } from "@/lib/stores/skills";
import { createContext, useContext } from "react";
import { defaultChat } from "@/lib/stores/ai-chat";

export const ChatModeSession = createContext(defaultChat);
export const useChatSession = () => useContext(ChatModeSession);

export const ChatModeResources = createContext<{
  filesRoot?: string;
  files: string[];
  openFiles: string[];
  skills: Skill[];
  imported: () => void;
}>({ files: [], openFiles: [], skills: [], imported: () => {} });
export const useChatResources = () => useContext(ChatModeResources);
