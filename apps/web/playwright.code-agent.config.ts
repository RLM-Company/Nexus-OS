import { defineConfig, devices } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// This UI suite intercepts the complete Code API contract, uses no AI requests,
// and needs only its own web server, independently of production/API fixtures.
const port = Number(process.env.KOSMORA_CODE_AGENT_E2E_PORT ?? "3412");
if (!Number.isSafeInteger(port) || port < 1024 || port > 65535)
  throw new Error("KOSMORA_CODE_AGENT_E2E_PORT must be a non-privileged TCP port");
const production = ["1", "true"].includes(process.env.KOSMORA_E2E_PRODUCTION ?? "");
// A combined acceptance run must exercise the same web artifact as the other suites.
// Normal standalone runs keep their clean build. Never rebuild a missing or stale pin.
const requiredBuild = process.env.KOSCODE_E2E_BUILD_ID;
if (requiredBuild !== undefined) {
  if (!production || !requiredBuild.trim())
    throw new Error("KOSCODE_E2E_BUILD_ID requires a nonempty ID and production mode");
  const actualBuild = readFileSync(join(__dirname, ".next", "BUILD_ID"), "utf8").trim();
  if (actualBuild !== requiredBuild) throw new Error("Koscode acceptance build ID mismatch");
}
const prepare = requiredBuild ? "" : "pnpm --filter @cosmora/contracts build && pnpm build && ";
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const fixtureBrowser = process.env.KOSCODE_UI_FIXTURE;
export default defineConfig({
  testDir: "./e2e",
  testMatch: "code-agent.spec.ts",
  timeout: 30_000,
  expect: { timeout: 15_000 },
  retries: 0,
  workers: 1,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
    launchOptions: executablePath
      ? {
          executablePath,
          ...(fixtureBrowser
            ? {
                args: [
                  "--disable-dev-shm-usage",
                  "--disable-gpu",
                  "--single-process",
                  "--no-zygote"
                ]
              }
            : {})
        }
      : {}
  },
  webServer: {
    command: production
      ? `${prepare}node node_modules/next/dist/bin/next start -H 127.0.0.1 -p ${port}`
      : `node node_modules/next/dist/bin/next dev --webpack -H 127.0.0.1 -p ${port}`,
    url: `http://127.0.0.1:${port}/code-agent`,
    reuseExistingServer: false,
    timeout: production ? 180_000 : 90_000,
    env: { NEXT_TELEMETRY_DISABLED: "1", COSMORA_API_ORIGIN: "http://127.0.0.1:3413" }
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }]
});
