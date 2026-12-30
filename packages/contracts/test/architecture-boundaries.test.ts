import { readdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sourceRoot = resolve(import.meta.dirname, "../../../apps/web/src");
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx"]);

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return sourceExtensions.has(extname(entry.name)) ? [path] : [];
  });

describe("architecture boundaries", () => {
  it("resolves web integration helpers from source before the server packages are built", () => {
    const coreDir = resolve(sourceRoot, "../../../packages/core");
    const manifest = JSON.parse(readFileSync(join(coreDir, "package.json"), "utf8")) as {
      exports: Record<string, { default: string }>;
    };
    const entry = manifest.exports["./integrations-browser"]?.default;
    expect(entry).toBe("./src/integrations-browser.ts");
    const source = readFileSync(join(coreDir, entry!), "utf8");
    expect(source).not.toMatch(/from\s+["'](?:node:|@cosmora\/core["'])/u);
    for (const file of sourceFiles(join(sourceRoot, "app", "custom-integrations"))) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(
        /@cosmora\/core\/(?:connector-records|connector-ranking|order-review)["']/u
      );
    }
  });

  it("keeps provider adapters and credentials out of the web application", () => {
    const forbidden = [
      /@cosmora\/model-gateway/,
      /@cosmora\/db/,
      /@cosmora\/policy-engine/,
      /@cosmora\/tool-runtime/,
      /(?:^|["'])\.\.\/\.\.\/api(?:\/|["'])/,
      /apps\/api/,
      /openai-compatible-adapter/,
      /anthropic-compatible-adapter/,
      /MODEL_API_KEY/,
      /\/chat\/completions/,
      /x-api-key/i,
      /authorization\s*:/i
    ];

    for (const file of sourceFiles(sourceRoot)) {
      const source = readFileSync(file, "utf8");
      for (const pattern of forbidden) {
        expect(source, `${file} must not match ${pattern}`).not.toMatch(pattern);
      }
    }
  });
});
