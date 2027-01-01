// A real daemon in a disposable profile. A deployment has only this folder, so its type check must
// not follow the path to the repository's own scripts.
type View = { id: string; status: string; request: unknown; devices: { id: string; name: string; access: string; online: boolean }[] };
export type Agent = {
  state: string;
  configure: (values: object) => Promise<View>;
  invite: (access: string) => Promise<{ link: string; code: string }>;
  view: () => Promise<View>;
  request: (request: object) => Promise<View>;
  stop: () => Promise<void>;
};
const fixture = await import(new URL("../../../scripts/connect-fixture.mjs", import.meta.url).href);
export const startRelay: (port: number, companion: string) => Promise<{ allow(id: string): void; close(): void }> = fixture.startRelay;
export const target: string = fixture.target;
export const startDaemon: (root: string) => Promise<Agent> = fixture.startDaemon;
