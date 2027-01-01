// No real editor buffers or saved permissions in the disposable test window.
export const useEditor = { getState: () => ({docs:{}}) };
export const dirtyPaths = () => [];
export const useSettings = { getState: () => ({agents:{permissionMode:"edit-project-ask",alwaysAsk:[]}}) };
