import { readFileSync } from "node:fs";
import { URL } from "node:url";
import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

// Browser fixtures have a separate type-checked project, outside the Next application.
const composerProject = "apps/web/tsconfig.composer-e2e.json";
const composerFiles = JSON.parse(
  readFileSync(new URL(composerProject, import.meta.url), "utf8")
).include.map((pattern) => "apps/web/" + pattern);

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/.next/**",
      "**/coverage/**",
      "**/node_modules/**",
      "**/*.d.ts",
      "**/*.d.mts"
    ]
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-import-type-side-effects": "error"
    }
  },
  {
    files: composerFiles,
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: [composerProject],
        tsconfigRootDir: import.meta.dirname
      }
    }
  },
  {
    files: ["**/*.config.{js,mjs,ts}", "**/*.mjs", "**/*.cjs"],
    ...tseslint.configs.disableTypeChecked
  }
);
