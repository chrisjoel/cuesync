#!/usr/bin/env python3
"""Write JMeter host properties for one http(s) BASE_URL."""

import os
import sys
from urllib.parse import urlparse


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: resolve_base_url.py BASE_URL GITHUB_ENV", file=sys.stderr)
        return 2
    raw, dest = sys.argv[1], sys.argv[2]
    url = urlparse(raw)
    if url.scheme not in ("http", "https") or not url.hostname:
        print(f"BASE_URL must be an http(s) URL, got {raw!r}", file=sys.stderr)
        return 1
    port = url.port or (443 if url.scheme == "https" else 80)
    path = url.path or "/"
    if url.query:
        path = f"{path}?{url.query}"
    with open(dest, "a", encoding="utf-8") as handle:
        handle.write(f"JMETER_PROTOCOL={url.scheme}\n")
        handle.write(f"JMETER_HOST={url.hostname}\n")
        handle.write(f"JMETER_PORT={port}\n")
        handle.write(f"JMETER_PATH={path}\n")
        handle.write(f"RESOLVED_BASE_URL={raw}\n")
    print(f"host={url.hostname} port={port} path={path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
