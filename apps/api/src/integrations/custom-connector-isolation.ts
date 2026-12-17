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

export function readConnectorKey(path: string) {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        (stat.mode & 0o077) !== 0 ||
        (stat.uid !== 0 && stat.uid !== process.getuid?.()) ||
        stat.size !== 43
      )
        return undefined;
      const value = readFileSync(fd, "utf8");
      if (
        !/^[A-Za-z0-9_-]{43}$/u.test(value) ||
        Buffer.from(value, "base64url").toString("base64url") !== value
      )
        return undefined;
      return value;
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
