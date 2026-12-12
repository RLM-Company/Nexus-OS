import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  mkdirSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const sha256 = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};

// Only standalone, quiescent snapshots are eligible. SQLite sidecars can
// change the logical contents without changing the authenticated main file.
const rejectSidecars = (file) => {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    try {
      lstatSync(file + suffix);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    throw new Error("SQLite backup must not have journal sidecars");
  }
};

const checkIntegrity = (file) => {
  // Read only the authenticated main file, without generating WAL/SHM files.
  // Immutable mode requires protected, quiescent backup custody.
  const uri = pathToFileURL(file);
  uri.searchParams.set("immutable", "1");
  const database = new DatabaseSync(uri.href, { readOnly: true });
  try {
    const rows = database.prepare("PRAGMA integrity_check").all();
    if (rows.length !== 1 || rows[0].integrity_check !== "ok") {
      throw new Error("SQLite backup integrity check failed");
    }
  } finally {
    database.close();
  }
};

export const createBackup = async (databaseUrl, directory) => {
  if (!databaseUrl || databaseUrl === ":memory:") throw new Error("A file database is required");
  const source = realpathSync(resolve(databaseUrl.replace(/^file:/u, "")));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const outputDirectory = realpathSync(directory);
  if (outputDirectory === dirname(source)) throw new Error("Use a separate backup directory");
  chmodSync(outputDirectory, 0o700);
  const createdAt = new Date().toISOString();
  const name = `cosmora-${createdAt.replace(/[:.]/gu, "-")}-${randomUUID()}.sqlite`;
  const destination = join(outputDirectory, name);
  const temporary = `${destination}.partial`;
  const manifestPath = `${destination}.json`;
  const temporaryManifest = `${manifestPath}.partial`;
  const database = new DatabaseSync(source, { readOnly: true, timeout: 5_000 });
  try {
    writeFileSync(temporary, "", { mode: 0o600, flag: "wx" });
    // SQLite's online backup includes committed WAL data while the service remains available.
    await backup(database, temporary);
    chmodSync(temporary, 0o600);
    rejectSidecars(temporary);
    checkIntegrity(temporary);
    const manifest = {
      version: 1,
      created_at: createdAt,
      file: name,
      bytes: statSync(temporary).size,
      sha256: await sha256(temporary)
    };
    writeFileSync(temporaryManifest, JSON.stringify(manifest, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx"
    });
    renameSync(temporary, destination);
    renameSync(temporaryManifest, manifestPath);
    return { manifestPath, ...manifest };
  } finally {
    database.close();
    rmSync(temporary, { force: true });
    rmSync(temporaryManifest, { force: true });
  }
};

export const verifyBackup = async (manifestPath, expectedManifestSha256) => {
  const manifestStat = lstatSync(manifestPath);
  if (!manifestStat.isFile() || manifestStat.nlink !== 1 || manifestStat.size > 16384)
    throw new Error("Invalid SQLite backup manifest file");
  const manifestBytes = readFileSync(manifestPath);
  const manifestSha256 = createHash("sha256").update(manifestBytes).digest("hex");
  if (expectedManifestSha256 !== undefined && manifestSha256 !== expectedManifestSha256)
    throw new Error("SQLite backup manifest checksum mismatch");
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (
    manifest.version !== 1 ||
    typeof manifest.created_at !== "string" ||
    !Number.isFinite(Date.parse(manifest.created_at)) ||
    typeof manifest.file !== "string" ||
    !/^cosmora-[\w-]+\.sqlite$/u.test(manifest.file) ||
    basename(manifest.file) !== manifest.file ||
    !Number.isSafeInteger(manifest.bytes) ||
    manifest.bytes <= 0 ||
    !/^[a-f0-9]{64}$/u.test(manifest.sha256 ?? "")
  ) {
    throw new Error("Invalid SQLite backup manifest");
  }
  const directory = realpathSync(dirname(resolve(manifestPath)));
  const candidate = join(directory, manifest.file);
  const info = lstatSync(candidate);
  if (!info.isFile() || info.nlink !== 1) throw new Error("Backup must be a regular file");
  const file = realpathSync(candidate);
  if (dirname(file) !== directory) throw new Error("Backup must remain in its manifest directory");
  rejectSidecars(file);
  if (statSync(file).size !== manifest.bytes || (await sha256(file)) !== manifest.sha256) {
    throw new Error("SQLite backup checksum mismatch");
  }
  checkIntegrity(file);
  rejectSidecars(file);
  if (!readFileSync(manifestPath).equals(manifestBytes))
    throw new Error("SQLite backup manifest changed during verification");
  return { ...manifest, file };
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const operation = process.argv[2];
  if (operation === "create") {
    const result = await createBackup(
      process.env.DATABASE_URL ?? "file:/var/lib/cosmora/cosmora.db",
      process.env.COSMORA_BACKUP_DIRECTORY ?? "/run/cosmora-backups"
    );
    process.stdout.write(`SQLite backup verified: ${result.manifestPath}\n`);
  } else if (operation === "verify" && process.argv[3]) {
    const result = await verifyBackup(process.argv[3]);
    process.stdout.write(`SQLite backup verified: ${result.file}\n`);
  } else {
    throw new Error("Use sqlite-backup.mjs create | verify <manifest.json>");
  }
}
