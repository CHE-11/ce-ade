import { defineConfig } from "@playwright/test";
import { relayKey } from "./tests/e2e/computer";

// Only the development server has the demo. The desktop's debug build is the computer that the
// phone controls.
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  workers: 3,
  use: { channel: process.env.PLAYWRIGHT_CHANNEL || undefined },
  webServer: {
    command: "node server.mjs --dev", url: "http://127.0.0.1:3000/demo", reuseExistingServer: false,
    env: { COMPANION_ENROLLMENT_KEY: relayKey, COMPANION_DESKTOP_IDS: "", PORT: "3000" },
  },
});
