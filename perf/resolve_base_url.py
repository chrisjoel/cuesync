#!/usr/bin/env python3
"""Write JMeter host properties for one http(s) BASE_URL."""

import os
import sys
from pathlib import Path
from urllib.parse import urlparse


def parse_base_url(raw: str):
    if any(ord(char) < 32 or ord(char) == 127 for char in raw):
        raise ValueError("BASE_URL must not contain control characters")
    try:
        url = urlparse(raw)
    except ValueError:
        raise ValueError("BASE_URL is malformed") from None
    if url.scheme not in ("http", "https") or not url.hostname:
        raise ValueError("BASE_URL must be an http(s) URL with a hostname")
    if url.username or url.password or url.fragment:
        raise ValueError("BASE_URL must not contain credentials or a fragment")
    try:
        port = url.port or (443 if url.scheme == "https" else 80)
    except ValueError:
        raise ValueError("BASE_URL contains an invalid port") from None
    return url, port


def resolve_output_path(dest: str) -> Path:
    try:
        destination = Path(dest).resolve()
        github_env = os.environ.get("GITHUB_ENV")
        allowed_github_env = Path(github_env).resolve() if github_env else None
    except (OSError, RuntimeError):
        raise ValueError("output path is invalid") from None
    if allowed_github_env:
        if destination != allowed_github_env:
            raise ValueError("output must be the current GITHUB_ENV file")
    else:
        try:
            destination.relative_to(Path(__file__).resolve().parent)
        except ValueError:
            raise ValueError("output must be inside perf/ when GITHUB_ENV is unset") from None
    return destination


def write_jmeter_environment(destination: Path, url, port: int) -> None:
    path = url.path or "/"
    with destination.open("a", encoding="utf-8") as handle:
        handle.write(f"JMETER_PROTOCOL={url.scheme}\n")
        handle.write(f"JMETER_HOST={url.hostname}\n")
        handle.write(f"JMETER_PORT={port}\n")
        handle.write(f"JMETER_PATH={path}\n")
    print(f"host={url.hostname} port={port} path={path}{' (query omitted)' if url.query else ''}")


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: resolve_base_url.py BASE_URL GITHUB_ENV", file=sys.stderr)
        return 2
    raw, dest = sys.argv[1:]
    try:
        url, port = parse_base_url(raw)
        destination = resolve_output_path(dest)
        write_jmeter_environment(destination, url, port)
    except ValueError as error:
        print(error, file=sys.stderr)
        return 2
    except OSError as error:
        print(f"could not write output file: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
