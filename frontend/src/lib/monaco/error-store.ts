import type { editor } from "monaco-editor";
import { create } from "zustand";

export type FileErrors = { project: string; path: string; errors: editor.IMarker[] };
export const useFileErrors = create<Record<string, FileErrors>>(() => ({}));
