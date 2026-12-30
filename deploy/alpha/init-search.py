#!/usr/bin/env python3
"""Create one private SearXNG file for a fresh Linux installation."""

import os
from pathlib import Path
import secrets
import stat
import tempfile

# Match the searxng account in the digest pinned by compose.search.yaml.
SEARCH_UID = 977
SEARCH_GID = 977

# Explicit engine choices. Keep Bing as a low-weight fallback for text:
# in the RU sample it also returned unrelated shopping links.
SETTINGS = """use_default_settings:
  engines:
    keep_only:
      - bing
      - mwmbl
      - wikipedia
      - bing images
      - wikicommons.images
engines:
  - name: bing
    weight: 0.075
    disabled: false
  - name: mwmbl
    disabled: false
  - name: wikipedia
    weight: 2.3
    disabled: false
    display_type: [list]
  - name: wiki text
    engine: mediawiki
    shortcut: kwiki
    search_type: text
    page_size: 3
    categories: [general]
    weight: 0.74
    disabled: false
  - name: bing images
    disabled: false
  - name: wikicommons.images
    disabled: false
general:
  debug: false
  enable_metrics: false
search:
  safe_search: 1
  formats:
    - html
    - json
server:
  secret_key: "{secret}"
  limiter: false
  public_instance: false
outgoing:
  request_timeout: 5.0
  max_request_timeout: 8.0
  pool_connections: 20
  pool_maxsize: 4
"""


def initialize(private):
    private.mkdir(mode=0o700, exist_ok=True)
    state = private.lstat()
    if (not stat.S_ISDIR(state.st_mode) or state.st_uid != os.geteuid()
            or stat.S_IMODE(state.st_mode) != 0o700):
        raise PermissionError("Expected a private 0700 directory owned by the operator")
    target = private / "search-settings.yml"
    # Publish a complete file exclusively, including when two operators race.
    with tempfile.NamedTemporaryFile(dir=private, prefix=".search-") as tmp:
        tmp.write(SETTINGS.format(secret=secrets.token_hex(32)).encode("utf-8"))
        tmp.flush()
        os.fchmod(tmp.fileno(), 0o400)
        os.fchown(tmp.fileno(), SEARCH_UID, SEARCH_GID)
        os.fsync(tmp.fileno())
        os.link(tmp.name, target)


if __name__ == "__main__":
    if os.name != "posix" or os.geteuid() != 0:
        raise SystemExit("Run as root on the Linux deployment host")
    try:
        initialize(Path(__file__).resolve().parent / "private")
    except FileExistsError:
        raise SystemExit("Existing settings preserved. Check the deployment directory.") from None
