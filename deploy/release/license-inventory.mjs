import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const directories = (path) =>
  readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => entry.name)
    .sort();
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function packageDirectories(path) {
  const result = [];
  for (const name of directories(path)) {
    if (name.startsWith(".")) continue;
    if (name.startsWith("@")) {
      for (const child of directories(join(path, name))) result.push(join(path, name, child));
    } else result.push(join(path, name));
  }
  return result;
}

function readPackage(path) {
  const file = join(path, "package.json");
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw Error("LICENSE_MANIFEST_INVALID");
  const pkg = JSON.parse(readFileSync(file, "utf8"));
  if (
    typeof pkg.name !== "string" ||
    !/^(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]{1,214}$/u.test(pkg.name) ||
    typeof pkg.version !== "string" ||
    !/^[a-zA-Z0-9.+-]{1,128}$/u.test(pkg.version)
  )
    throw Error("LICENSE_MANIFEST_INVALID");
  const declared =
    typeof pkg.license === "string" && pkg.license.length <= 512 ? pkg.license : null;
  const notices = [];
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (!/^(?:license|licence|copying|notice)(?:[._-].*)?$/iu.test(entry.name)) continue;
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    const notice = join(path, entry.name);
    const size = lstatSync(notice).size;
    if (size > 2 * 1024 * 1024) continue;
    notices.push({ name: entry.name, sha256: hash(readFileSync(notice)), bytes: size });
  }
  notices.sort((a, b) => a.name.localeCompare(b.name, "en"));
  return { name: pkg.name, version: pkg.version, declared_license: declared, notices };
}

/** Inventory of the installed pnpm virtual store, not an SBOM of the shipping
 * Docker/Windows binaries. Never infer redistribution rights from SPDX alone. */
export function inspectInstalledLicenses(store) {
  if (!lstatSync(store).isDirectory()) throw Error("LICENSE_STORE_INVALID");
  const packages = new Map();
  let unreadable = 0;
  for (const entry of directories(store)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    let paths;
    try {
      paths = packageDirectories(join(store, entry, "node_modules"));
    } catch {
      unreadable++;
      continue;
    }
    for (const path of paths) {
      try {
        const item = readPackage(path);
        const key = JSON.stringify([item.name, item.version, item.declared_license, item.notices]);
        packages.set(key, item);
      } catch {
        unreadable++;
      }
    }
  }
  const items = [...packages.values()].sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b), "en")
  );
  return {
    format: "kosmora.installed-js-license-inventory.v1",
    package_count: items.length,
    unreadable_entries: unreadable,
    missing_license_or_notice: items.filter(
      (item) => !item.declared_license || !item.notices.length
    ).length,
    items,
    shipped_binary_coverage_verified: false,
    redistribution_review_verified: false
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [store, ...extra] = process.argv.slice(2);
    if (!store || extra.length) throw Error();
    const report = inspectInstalledLicenses(store);
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.package_count || report.unreadable_entries) process.exitCode = 2;
  } catch {
    process.stderr.write("LICENSE_INVENTORY_FAILED\n");
    process.exitCode = 1;
  }
}
