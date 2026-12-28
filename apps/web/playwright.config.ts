import { defineConfig, devices } from "@playwright/test";

// The browser and the API's exact origin check must use the same local address.
const webOrigin = "http://127.0.0.1:3000";
const production = ["1", "true"].includes(process.env.KOSMORA_E2E_PRODUCTION ?? "");

export default defineConfig({
  testDir: "./e2e",
  // These suites use dedicated HTTP/SQLite fixtures. Memory mutations require
  // an idle owner and must not race the parallel Work acceptance scenarios.
  testIgnore: [
    "**/github-issues.spec.ts",
    "**/history-compaction.spec.ts",
    "**/context-memory.spec.ts",
    // Heavy 100-agent fixture runs in its own single-worker dedicated suite.
    "**/stars-map-scale.spec.ts"
  ],
  timeout: 30_000,
  expect: { timeout: 15_000 },
  retries: process.env.CI ? 1 : 0,
  // Keep the retry for diagnostics; a recovered failure must still fail the gate.
  failOnFlakyTests: Boolean(process.env.CI),
  workers: 2,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: webOrigin,
    trace: "retain-on-failure"
  },
  webServer: [
    {
      command:
        "pnpm --dir ../api exec node --require ../../scripts/windows-node-user.cjs --import tsx --conditions=development test/fixtures/integration-server.ts",
      url: "http://127.0.0.1:3100/api/v1/health",
      stdout: "pipe",
      stderr: "pipe",
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        ...process.env,
        NODE_ENV: "development",
        WEB_ORIGIN: webOrigin,
        LOG_LEVEL: "error",
        MODEL_PROVIDER: "mock",
        KOSMORA_GRAPH_WORKSPACE_ENABLED: "true",
        DATABASE_URL: `file:./data/e2e-b0.1-${process.pid}-${Date.now()}.db`,
        MOCK_PROVIDER_MODE: "slow_stream",
        MANAGER_TIMEOUT_MS: "60000"
      }
    },
    {
      command: production
        ? "pnpm --filter @cosmora/contracts build && pnpm build && pnpm start"
        : "pnpm dev",
      url: webOrigin,
      reuseExistingServer: false,
      timeout: production ? 180_000 : 60_000,
      env: {
        ...process.env,
        COSMORA_API_ORIGIN: "http://127.0.0.1:3100",
        NEXT_TELEMETRY_DISABLED: "1"
      }
    }
  ],
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }]
});
