import type { Skill } from "@/lib/stores/skills";
import { createContext, useContext } from "react";
import { defaultChat } from "@/lib/stores/ai-chat";

export const ChatSession = createContext(defaultChat);
export const useChatSession = () => useContext(ChatSession);

export const ChatResources = createContext<{
  filesRoot?: string;
  files: string[];
  skills: Skill[];
  imported: () => void;
}>({ files: [], skills: [], imported: () => {} });
export const useChatResources = () => useContext(ChatResources);
