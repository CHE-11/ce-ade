import { createContext } from "react";
import type { WikiMatch } from "@/lib/knowledge-completion";

export const VaultFiles = createContext<{
  root: string;
  paths: readonly string[];
  matches: readonly WikiMatch[];
  revision: number;
}>({ root: "", paths: [], matches: [], revision: 0 });
