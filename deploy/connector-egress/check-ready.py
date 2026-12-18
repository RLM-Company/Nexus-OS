"""A stale socket path does not indicate a listening relay."""
import socket
import time

for _ in range(100):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(0.2)
            client.connect("/run/kosmora-egress/https.sock")
        break
    except OSError:
        time.sleep(0.1)
else:
    raise SystemExit("Connector listener unavailable")
