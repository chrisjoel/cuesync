#!/usr/bin/env python3
"""Fail when a JMeter CSV result exceeds the agreed error percentage."""

import csv
import sys


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: check_jtl.py results.jtl MAX_ERROR_PERCENT", file=sys.stderr)
        return 2
    path, limit = sys.argv[1], float(sys.argv[2])
    if limit < 0 or limit > 100:
        print("MAX_ERROR_PERCENT must be between 0 and 100", file=sys.stderr)
        return 2
    with open(path, newline="") as handle:
        rows = list(csv.DictReader(handle))
    if not rows or "success" not in rows[0]:
        print("JMeter result has no samples or no success column", file=sys.stderr)
        return 1
    failed = [row for row in rows if row["success"].strip().lower() != "true"]
    percent = 100.0 * len(failed) / len(rows)
    print(
        f"samples={len(rows)} failed={len(failed)} "
        f"error_percent={percent:.2f} threshold={limit}"
    )
    if percent > limit:
        print("error rate is above the threshold", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
