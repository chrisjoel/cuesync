#!/usr/bin/env bash
# Delete the local cluster (everything inside it disappears - that is the point of a lab).
set -euo pipefail
kind delete cluster --name cuesync
