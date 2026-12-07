import { readFileSync } from "node:fs";
import {
  computeCodeAgentSnapshotDigest,
  createCodeAgentHttpExecutor,
  assertFormaCheckResult,
  type CodeAgentWorkspaceRunner
} from "@cosmora/tool-runtime";

/** API never opens an OCI socket or launches a host process. Operator-only origin and secret. */
export function configuredCodeAgentExecutor(
  environment: NodeJS.ProcessEnv = process.env
): CodeAgentWorkspaceRunner {
  const url = environment.CODE_AGENT_EXECUTOR_URL;
  const tokenFile = environment.CODE_AGENT_EXECUTOR_TOKEN_FILE;
  const primary =
    url && tokenFile
      ? createCodeAgentHttpExecutor({ url, token: readFileSync(tokenFile, "utf8").trim() })
      : null;
  const formaUrl = environment.CODE_AGENT_FORMA_EXECUTOR_URL;
  const formaTokenFile = environment.CODE_AGENT_FORMA_EXECUTOR_TOKEN_FILE;
  const geometry =
    formaUrl && formaTokenFile
      ? createCodeAgentHttpExecutor({
          url: formaUrl,
          token: readFileSync(formaTokenFile, "utf8").trim()
        })
      : null;
  return {
    run: async (input) => {
      const executor = input.check === "forma" ? geometry : primary;
      if (executor) {
        const result = await executor.run(input);
        if (input.check === "forma") assertFormaCheckResult(result, input.files);
        return result;
      }
      return {
        status: "unavailable",
        snapshotDigest: computeCodeAgentSnapshotDigest(input.files),
        exitCode: null,
        stdout: "",
        stderr:
          input.check === "forma"
            ? "FORMA_EXECUTOR_UNAVAILABLE"
            : "CODE_AGENT_EXECUTOR_UNAVAILABLE",
        truncated: false,
        cleanupVerified: false,
        journal: [
          {
            at: new Date().toISOString(),
            event: "unavailable",
            detail: "Configure the internal authenticated executor"
          }
        ]
      };
    }
  };
}
