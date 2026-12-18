import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { createConnection, isIPv4 } from "node:net";
import { checkServerIdentity, connect } from "node:tls";

export const connectorSocket = "/run/kosmora-egress/https.sock";
export const keyFile = "/run/secrets/kosmora_connector_key";

export function connectorMasterKey(env: NodeJS.ProcessEnv) {
  const file = env.KOSMORA_CUSTOM_CONNECTOR_MASTER_KEY_FILE;
  if (file === undefined) return env.KOSMORA_CUSTOM_CONNECTOR_MASTER_KEY;
  if (file !== keyFile || env.KOSMORA_CUSTOM_CONNECTOR_MASTER_KEY !== undefined) return undefined;
  return readConnectorKey(file);
}

export function readOwnerMfaKey(env: NodeJS.ProcessEnv) {
  if (env.KOSMORA_MFA_KEY_FILE === undefined) return env.KOSMORA_MFA_KEY;
  const path = "/run/secrets/kosmora_owner_mfa_key";
  if (env.KOSMORA_MFA_KEY_FILE !== path || env.KOSMORA_MFA_KEY !== undefined)
    throw Error("INVALID_MFA_KEY_SOURCE");
  const value = readPrivateFile(path, 64);
  if (!value || !/^[a-f0-9]{64}$/u.test(value)) throw Error("INVALID_MFA_KEY_FILE");
  return value;
}
export function readConnectorKey(path: string) {
  const value = readPrivateFile(path, 43);
  if (
    !value ||
    !/^[A-Za-z0-9_-]{43}$/u.test(value) ||
    Buffer.from(value, "base64url").toString("base64url") !== value
  )
    return undefined;
  return value;
}
export function readGithubToken(env: NodeJS.ProcessEnv) {
  if (env.GITHUB_PUBLIC_READ === "true") return undefined;
  const file = env.GITHUB_TOKEN_FILE;
  if (file === undefined) return env.GITHUB_TOKEN;
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (
    file !== "/run/secrets/kosmora_github_token" ||
    env.GITHUB_TOKEN !== undefined ||
    env.GITHUB_PUBLIC_READ !== "false" ||
    !env.GITHUB_OWNER_ID?.trim() ||
    !/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/u.test(repo) ||
    [".", ".."].includes(repo.split("/")[1] ?? "")
  )
    throw Error("INVALID_GITHUB_TOKEN_SOURCE");
  const token = readPrivateFile(file, 20, 514)?.replace(/\r?\n$/u, "");
  if (!token || !/^[A-Za-z0-9_-]{20,512}$/u.test(token)) throw Error("INVALID_GITHUB_TOKEN_FILE");
  return token;
}

function readPrivateFile(path: string, size: number, maxSize = size) {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        (stat.mode & 0o077) !== 0 ||
        (stat.uid !== 0 && stat.uid !== process.getuid?.()) ||
        stat.size < size ||
        stat.size > maxSize
      )
        return undefined;
      const value = readFileSync(fd, "utf8");
      return Buffer.byteLength(value) === stat.size ? value : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

export function hasConnectorSocket(path = connectorSocket) {
  try {
    const stat = lstatSync(path);
    return stat.isSocket() && (stat.mode & 0o077) === 0 && stat.uid === 65532;
  } catch {
    return false;
  }
}

// Only the pinned IPv4 address and TLS ciphertext cross the local socket.
// The relay cannot terminate TLS. Hostname checks stay in the API process.
export function isolatedTls(address: string, hostname: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!isIPv4(address)) throw Error("CUSTOM_DESTINATION_NOT_PUBLIC");
  if (!hasConnectorSocket()) throw Error("CUSTOM_EGRESS_UNAVAILABLE");
  const channel = createConnection({ path: connectorSocket, signal });
  try {
    channel.write(Buffer.from(address.split(".").map(Number)));
    return connect({
      socket: channel,
      servername: hostname,
      rejectUnauthorized: true,
      checkServerIdentity: (_host, cert) => checkServerIdentity(hostname, cert)
    });
  } catch (error) {
    channel.destroy();
    throw error;
  }
}
