import { lstatSync, readFileSync } from "node:fs";
import {
  assembleCatalogPublication,
  reviewCatalogSubmission
} from "./custom-connector-publication.js";

// Offline operator tooling only. Use reviewed files in protected local custody.
// Never reads environment secrets, writes a catalog, or contacts a provider.
function boundedFile(path: string | undefined, maximum: number) {
  if (!path) throw Error("CUSTOM_PUBLICATION_INVALID");
  const info = lstatSync(path);
  if (!info.isFile() || info.nlink !== 1 || info.size > maximum)
    throw Error("CUSTOM_PUBLICATION_INVALID");
  const raw = readFileSync(path, "utf8");
  if (Buffer.byteLength(raw) > maximum) throw Error("CUSTOM_PUBLICATION_INVALID");
  return raw;
}

try {
  const [action, ...args] = process.argv.slice(2);
  if (action === "review" && args.length === 1) {
    const reviewed = reviewCatalogSubmission(boundedFile(args[0], 800_000));
    process.stdout.write(JSON.stringify(reviewed, null, 2) + "\n");
  } else if (action === "assemble" && args.length === 5) {
    const [current, pin, submission, reviewPin, version] = args;
    const candidate = assembleCatalogPublication({
      current: boundedFile(current, 120_000),
      current_sha256: pin!,
      submission: boundedFile(submission, 800_000),
      reviewed_submission_sha256: reviewPin!,
      expected_entry_version: Number(version)
    });
    process.stdout.write(JSON.stringify(candidate, null, 2) + "\n");
  } else throw Error("CUSTOM_PUBLICATION_INVALID");
} catch (error) {
  const message =
    error instanceof Error && /^CUSTOM_[A-Z0-9_]+$/u.test(error.message)
      ? error.message
      : "CUSTOM_PUBLICATION_FAILED";
  process.stderr.write(message + "\n");
  process.exitCode = 1;
}
