import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  use: { channel: process.env.PLAYWRIGHT_CHANNEL || undefined },
});
