#!/usr/bin/env python3
"""Write JMeter host properties for one http(s) BASE_URL."""

import os
import sys
from pathlib import Path
from urllib.parse import urlparse


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: resolve_base_url.py BASE_URL GITHUB_ENV", file=sys.stderr)
        return 2
    raw, dest = sys.argv[1], sys.argv[2]
    if any(ord(char) < 32 or ord(char) == 127 for char in raw):
        print("BASE_URL must not contain control characters", file=sys.stderr)
        return 2
    try:
        url = urlparse(raw)
    except ValueError:
        print("BASE_URL is malformed", file=sys.stderr)
        return 2
    if url.scheme not in ("http", "https") or not url.hostname:
        print("BASE_URL must be an http(s) URL with a hostname", file=sys.stderr)
        return 1
    if url.username or url.password or url.fragment:
        print("BASE_URL must not contain credentials or a fragment", file=sys.stderr)
        return 2
    try:
        port = url.port or (443 if url.scheme == "https" else 80)
    except ValueError:
        print("BASE_URL contains an invalid port", file=sys.stderr)
        return 2
    path = url.path or "/"
    if url.query:
        path = f"{path}?{url.query}"
    try:
        destination = Path(dest).resolve()
        github_env = os.environ.get("GITHUB_ENV")
        allowed_github_env = Path(github_env).resolve() if github_env else None
    except (OSError, RuntimeError):
        print("output path is invalid", file=sys.stderr)
        return 2
    if allowed_github_env:
        if destination != allowed_github_env:
            print("output must be the current GITHUB_ENV file", file=sys.stderr)
            return 2
    else:
        try:
            destination.relative_to(Path(__file__).resolve().parent)
        except ValueError:
            print("output must be inside perf/ when GITHUB_ENV is unset", file=sys.stderr)
            return 2
    with destination.open("a", encoding="utf-8") as handle:
        handle.write(f"JMETER_PROTOCOL={url.scheme}\n")
        handle.write(f"JMETER_HOST={url.hostname}\n")
        handle.write(f"JMETER_PORT={port}\n")
        handle.write(f"JMETER_PATH={path}\n")
        handle.write(f"RESOLVED_BASE_URL={raw}\n")
    safe_path = url.path or "/"
    print(f"host={url.hostname} port={port} path={safe_path}{' (query omitted)' if url.query else ''}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
