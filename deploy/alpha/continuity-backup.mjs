import { createHash } from "node:crypto";
import {
  chmodSync,
  constants,
  copyFileSync,
  createReadStream,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { createBackup, verifyBackup } from "./sqlite-backup.mjs";

const INDEX = "continuity.json";
const CONTRACT = {
  consistency: "offline-quiesced-sources",
  restore_into_fresh_directory: true,
  requires_compatible_application_schema: true,
  encrypted_features_may_require_original_external_keys: true,
  secrets_included_as_configuration: false
};
const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const validName = (name) =>
  name !== "." &&
  name !== ".." &&
  !/[<>"|?*/\\:\u0000-\u001f\u007f]/u.test(name) &&
  !/[. ]$/u.test(name) &&
  !/^(?:aux|nul|con|prn|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name);
const inside = (base, path) => {
  const rel = relative(base, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
};

const canonical = (path, method) => {
  const source = resolve(path);
  if (!lstatSync(source)[method]())
    throw new Error("Expected a regular file or directory, not a symlink");
  return realpathSync(source);
};

const sha256 = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};

const copyPrivate = (source, destination) => {
  copyFileSync(source, destination, constants.COPYFILE_EXCL);
  chmodSync(destination, 0o600);
};

const fileTree = (root) => {
  const result = [];
  const walk = (base, prefix) => {
    const names = readdirSync(base).sort(byteOrder);
    const seen = new Set();
    for (const name of names) {
      const folded = name.normalize("NFC").toLowerCase();
      if (!validName(name) || seen.has(folded))
        throw new Error("Unsupported or ambiguous artifact name");
      seen.add(folded);
      const source = join(base, name);
      const key = prefix + name;
      const stat = lstatSync(source, { bigint: true });
      if (stat.isDirectory()) {
        result.push({ key, type: "directory" });
        walk(source, key + "/");
      } else if (stat.isFile()) {
        if (/\.(?:tmp|asset-tmp|partial)$/iu.test(name))
          throw new Error(
            "Artifact tree includes an unfinished file; confirm all writers have stopped"
          );
        if (stat.nlink !== 1n) throw new Error("Hard-linked artifacts are not supported");
        const bytes = Number(stat.size);
        if (!Number.isSafeInteger(bytes)) throw new Error("Artifact too large");
        result.push({
          key,
          type: "file",
          bytes,
          fingerprint: [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join(":")
        });
      } else {
        throw new Error("Artifact tree includes a symlink or special file");
      }
    }
  };
  walk(root, "");
  return result;
};
const artifactPath = (root, key) => join(root, ...key.split("/"));
const schemaAt = (file) => {
  // All callers inspect standalone snapshot bytes, not the live source.
  const uri = pathToFileURL(file);
  uri.searchParams.set("immutable", "1");
  const db = new DatabaseSync(uri.href, { readOnly: true });
  try {
    const row = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='__drizzle_migrations'")
      .get();
    const journal = row
      ? db
          .prepare(
            "SELECT id, hash, created_at FROM __drizzle_migrations ORDER BY created_at DESC, id DESC LIMIT 1"
          )
          .get()
      : null;
    return {
      sqlite_schema_version: db.prepare("PRAGMA schema_version").get().schema_version,
      sqlite_user_version: db.prepare("PRAGMA user_version").get().user_version,
      latest_migration: journal ? { ...journal } : null
    };
  } finally {
    db.close();
  }
};
const prepareIndex = (root, manifest) => {
  const path = join(root, INDEX);
  writeFileSync(path + ".partial", JSON.stringify(manifest, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600
  });
  return path + ".partial";
};

export const createContinuityBackup = async ({ database, artifacts, parent, offline }) => {
  if (offline !== true) throw new Error("Stop all local writers before using --offline");
  const db = canonical(database, "isFile");
  const files = canonical(artifacts, "isDirectory");
  const out = canonical(parent, "isDirectory");
  if (inside(files, db) || inside(files, out) || inside(out, files) || inside(out, db))
    throw new Error("Use separate SQLite, artifact and output locations");
  const entries = fileTree(files);
  const root = mkdtempSync(join(out, "kosmora-backup-"));
  let observer;
  try {
    chmodSync(root, 0o700);
    observer = new DatabaseSync(db, { readOnly: true, timeout: 5000 });
    const before = observer.prepare("PRAGMA data_version").get().data_version;
    const snapshot = await createBackup(db, join(root, "sqlite"));
    const snapshotSchema = schemaAt(join(root, "sqlite", snapshot.file));
    const output = join(root, "artifacts");
    mkdirSync(output, { mode: 0o700 });
    const inventory = [];
    for (const entry of entries) {
      const path = artifactPath(output, entry.key);
      if (entry.type === "directory") {
        mkdirSync(path, { mode: 0o700 });
        inventory.push(entry);
      } else {
        copyPrivate(artifactPath(files, entry.key), path);
        inventory.push({
          key: entry.key,
          type: "file",
          bytes: entry.bytes,
          sha256: await sha256(path)
        });
      }
    }
    if (
      JSON.stringify(fileTree(files)) !== JSON.stringify(entries) ||
      observer.prepare("PRAGMA data_version").get().data_version !== before
    )
      throw new Error("Snapshot sources changed during capture; stop all local writers");
    const manifest = {
      version: 1,
      created_at: snapshot.created_at,
      schema: snapshotSchema,
      requirements: CONTRACT,
      sqlite_manifest: `sqlite/${snapshot.file}.json`,
      sqlite_manifest_sha256: await sha256(snapshot.manifestPath),
      artifacts: inventory
    };
    const partial = prepareIndex(root, manifest);
    const verified = await verifyIndex(root, INDEX + ".partial");
    const manifestPath = join(root, INDEX);
    renameSync(partial, manifestPath);
    if ((await sha256(manifestPath)) !== verified.manifestSha256)
      throw new Error("Continuity manifest changed during publication");
    return { manifestPath, directory: root, manifestSha256: verified.manifestSha256 };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  } finally {
    observer?.close();
  }
};

const verifyIndex = async (dir, index, expectedManifestSha256) => {
  const root = canonical(dir, "isDirectory");
  const manifestPath = canonical(join(root, index), "isFile");
  // Parse and authenticate the very same bytes before trusting any inventory entry.
  const manifestBytes = readFileSync(manifestPath);
  const manifestSha256 = createHash("sha256").update(manifestBytes).digest("hex");
  if (
    expectedManifestSha256 !== undefined &&
    (!/^[a-f0-9]{64}$/u.test(expectedManifestSha256) || manifestSha256 !== expectedManifestSha256)
  )
    throw new Error("Continuity manifest trust anchor mismatch");
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (
    manifest?.version !== 1 ||
    typeof manifest.created_at !== "string" ||
    !Number.isFinite(Date.parse(manifest.created_at)) ||
    JSON.stringify(manifest.requirements) !== JSON.stringify(CONTRACT) ||
    !/^sqlite\/cosmora-[\w-]+\.sqlite\.json$/u.test(manifest.sqlite_manifest ?? "") ||
    !Array.isArray(manifest.artifacts)
  )
    throw new Error("Invalid continuity manifest");
  const sqliteDir = canonical(join(root, "sqlite"), "isDirectory");
  const sqliteManifest = canonical(join(root, manifest.sqlite_manifest), "isFile");
  if (dirname(sqliteManifest) !== sqliteDir) throw new Error("Unexpected SQLite manifest path");
  const declaredDatabase = sqliteManifest.slice(0, -5);
  canonical(declaredDatabase, "isFile");
  if (
    JSON.parse(readFileSync(sqliteManifest, "utf8"))?.file !== relative(sqliteDir, declaredDatabase)
  )
    throw new Error("SQLite snapshot file mismatch");
  // Bind the nested database checksum to the independently pinned root index.
  // Legacy bundles can be inspected without claiming independently pinned trust.
  if (
    (expectedManifestSha256 !== undefined || manifest.sqlite_manifest_sha256 !== undefined) &&
    !/^[a-f0-9]{64}$/u.test(manifest.sqlite_manifest_sha256 ?? "")
  )
    throw new Error("Continuity SQLite manifest trust anchor missing or invalid");
  const sqlite = await verifyBackup(sqliteManifest, manifest.sqlite_manifest_sha256);
  if (
    sqlite.file !== declaredDatabase ||
    sqlite.created_at !== manifest.created_at ||
    JSON.stringify(manifest.schema) !== JSON.stringify(schemaAt(sqlite.file))
  )
    throw new Error("SQLite snapshot metadata mismatch");
  const files = canonical(join(root, "artifacts"), "isDirectory");
  const actual = fileTree(files);
  if (actual.length !== manifest.artifacts.length) throw new Error("Artifact inventory mismatch");
  for (const [i, entry] of actual.entries()) {
    const saved = manifest.artifacts[i];
    if (saved?.key !== entry.key || saved.type !== entry.type)
      throw new Error("Artifact inventory mismatch");
    if (
      entry.type === "file" &&
      (saved.bytes !== entry.bytes ||
        saved.sha256 !== (await sha256(artifactPath(files, entry.key))))
    )
      throw new Error("Artifact checksum mismatch");
  }
  if ((await sha256(manifestPath)) !== manifestSha256)
    throw new Error("Continuity manifest changed during verification");
  return { manifestPath, manifest, manifestSha256, sqlite, files, directory: root };
};

/** Trusted digest must be saved independently of the backup bundle.
 * Internal checksums alone detect corruption, not malicious manifest replacement. */
export const verifyContinuityBackup = async (dir, expectedManifestSha256) => {
  return verifyIndex(dir, INDEX, expectedManifestSha256);
};

export const restoreContinuityBackup = async ({ bundle, parent, expectedManifestSha256 }) => {
  const verified = await verifyContinuityBackup(bundle, expectedManifestSha256);
  const out = canonical(parent, "isDirectory");
  if (inside(verified.directory, out)) throw new Error("Restore outside the source bundle");
  const directory = mkdtempSync(join(out, "kosmora-restore-"));
  try {
    chmodSync(directory, 0o700);
    const artifactDirectory = join(directory, "artifacts");
    mkdirSync(artifactDirectory, { mode: 0o700 });
    for (const entry of verified.manifest.artifacts) {
      const path = artifactPath(artifactDirectory, entry.key);
      if (entry.type === "directory") mkdirSync(path, { mode: 0o700 });
      else {
        copyPrivate(artifactPath(verified.files, entry.key), path);
        if ((await sha256(path)) !== entry.sha256)
          throw new Error("Restored artifact checksum mismatch");
      }
    }
    const databasePath = join(directory, "cosmora.db");
    copyPrivate(verified.sqlite.file, databasePath);
    if ((await sha256(databasePath)) !== verified.sqlite.sha256)
      throw new Error("Restored SQLite checksum mismatch");
    schemaAt(databasePath);
    // Mark a complete recovery only after all bytes have been checked in the new directory.
    writeFileSync(
      join(directory, "restore-complete.json"),
      JSON.stringify(
        {
          version: 1,
          snapshot_created_at: verified.manifest.created_at,
          manifest_sha256: verified.manifestSha256,
          independently_pinned: expectedManifestSha256 !== undefined,
          production_promotion_authorized: false,
          schema: verified.manifest.schema,
          requirements: CONTRACT
        },
        null,
        2
      ) + "\n",
      { flag: "wx", mode: 0o600 }
    );
    return { directory, databasePath, artifactDirectory };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, ...args] = process.argv.slice(2);
  if (action === "create" && args.length === 4 && args[0] === "--offline") {
    process.stdout.write(
      (
        await createContinuityBackup({
          offline: true,
          database: args[1],
          artifacts: args[2],
          parent: args[3]
        })
      ).directory + "\n"
    );
  } else if (action === "verify" && (args.length === 1 || args.length === 2)) {
    await verifyContinuityBackup(args[0], args[1]);
    process.stdout.write("Continuity bundle verified\n");
  } else if (action === "restore" && (args.length === 2 || args.length === 3)) {
    process.stdout.write(
      (
        await restoreContinuityBackup({
          bundle: args[0],
          parent: args[1],
          expectedManifestSha256: args[2]
        })
      ).directory + "\n"
    );
  } else {
    throw new Error(
      "Use continuity-backup.mjs create --offline <sqlite-file> <artifact-dir> <output-parent> | verify <bundle> [trusted-manifest-sha256] | restore <bundle> <output-parent> [trusted-manifest-sha256]"
    );
  }
}
