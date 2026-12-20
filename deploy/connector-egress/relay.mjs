import { createServer, createConnection } from "node:net";
import { chmodSync } from "node:fs";
import { selectPublicConnectorAddress } from "./custom-connector-https.js";

const socketPath = "/run/kosmora-egress/https.sock";
process.umask(0o077);
const relay = createServer((client) => {
  let peer;
  const stop = () => {
    client.destroy();
    peer?.destroy();
  };
  const deadline = setTimeout(stop, 12000);
  client.once("close", () => {
    clearTimeout(deadline);
    peer?.destroy();
  });
  client.once("error", stop);
  function start() {
    // Four binary IP octets followed by the beginning of a TLS ClientHello.
    const prefix = client.read(10);
    if (!prefix) return;
    client.off("readable", start);
    try {
      if (prefix[4] !== 22 || prefix[5] !== 3 || prefix[9] !== 1) return stop();
      const host = selectPublicConnectorAddress([
        { address: prefix.subarray(0, 4).join("."), family: 4 }
      ]);
      peer = createConnection({ host, port: 443, family: 4 });
      peer.once("error", stop);
      peer.once("close", () => client.end());
      peer.write(prefix.subarray(4));
      client.pipe(peer).pipe(client);
    } catch {
      stop();
    }
  }
  client.on("readable", start);
});
relay.maxConnections = 16;
relay.listen(socketPath, () => chmodSync(socketPath, 0o600));
