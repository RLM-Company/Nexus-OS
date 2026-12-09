import { readFile } from "node:fs/promises";
import { evaluatePairedAI } from "../packages/core/src/ai-evaluation.ts";

const [path] = process.argv.slice(2);
if (!path) throw new Error("Pass a sanitized JSON array of paired evaluation observations");
const bytes = await readFile(path);
if (bytes.length > 4_000_000) throw new Error("Evaluation input too large");
const report = evaluatePairedAI(JSON.parse(bytes.toString("utf8")));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.status === "PASS" ? 0 : report.status === "FAIL" ? 1 : 2;
