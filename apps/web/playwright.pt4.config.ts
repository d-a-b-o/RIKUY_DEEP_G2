import { defineConfig, devices } from "@playwright/test";
import base from "./playwright.config";

export default defineConfig(base, {
  grep: /@regression/,
  forbidOnly: true,
  workers: 1,
  outputDir: "test-results/pt4",
  reporter: [
    ["list"],
    ["html", { outputFolder: "playwright-report/pt4", open: "never" }],
    ["json", { outputFile: "playwright-report/pt4-results.json" }],
    ["./e2e/support/pt4-reporter.ts"],
  ],
  use: { trace: "retain-on-failure", video: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "msedge", use: { ...devices["Desktop Edge"], channel: "msedge" } },
  ],
});
