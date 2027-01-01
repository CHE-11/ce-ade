import { defineConfig } from "@playwright/test";

// Only the development server has the demo. The desktop's debug build is the computer that the
// phone controls.
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  workers: 3,
  use: { channel: process.env.PLAYWRIGHT_CHANNEL || undefined },
  webServer: [{
    command: "pnpm dev", url: "http://127.0.0.1:3000/demo", reuseExistingServer: false,
  }],
});
