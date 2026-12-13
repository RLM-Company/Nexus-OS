import { lstatSync, readFileSync } from "node:fs";
import { assessCommercialProposal } from "./release-commercial-preflight.js";

try {
  const [file, ...extra] = process.argv.slice(2);
  if (!file || extra.length) throw Error();
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024) throw Error();
  const report = assessCommercialProposal(JSON.parse(readFileSync(file, "utf8")) as unknown);
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.configuration_checks_passed) process.exitCode = 2;
} catch {
  // Parser errors can contain fragments of operator-supplied JSON.
  process.stderr.write("PRELAUNCH_COMMERCIAL_INPUT_INVALID\n");
  process.exitCode = 1;
}
