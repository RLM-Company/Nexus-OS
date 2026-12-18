"""One-time root-only provisioning. Never rotate or print an existing key."""
import base64
import os
from pathlib import Path
import secrets
import stat

if os.geteuid() != 0:
    raise SystemExit("Run as the VPS operator")
os.umask(0o077)
root = Path("/opt/kosmora/connector-secrets")
root.mkdir(mode=0o700, exist_ok=True)
directory = root.lstat()
if not stat.S_ISDIR(directory.st_mode) or directory.st_uid or stat.S_IMODE(directory.st_mode) != 0o700:
    raise SystemExit("Unsafe secret directory")
target = root / "connector.key"
try:
    with os.fdopen(os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o400), "wb") as stream:
        stream.write(secrets.token_urlsafe(32).encode("ascii"))
        stream.flush()
        os.fsync(stream.fileno())
except FileExistsError:
    pass

info = target.lstat()
if (not stat.S_ISREG(info.st_mode) or info.st_uid or info.st_nlink != 1
        or stat.S_IMODE(info.st_mode) != 0o400 or info.st_size != 43):
    raise SystemExit("Unsafe existing connector key. No rotation performed.")
value = target.read_bytes()
try:
    canonical = base64.urlsafe_b64encode(base64.b64decode(value + b"=", altchars=b"-_", validate=True)).rstrip(b"=")
except ValueError:
    raise SystemExit("Invalid existing connector key") from None
if canonical != value:
    raise SystemExit("Non-canonical existing connector key")
print("Connector key ready. Root-only mode 0400.")
