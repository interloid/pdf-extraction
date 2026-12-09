#!/usr/bin/env sh
# One-time setup on macOS / Linux.
set -e
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "Node.js 20+ is required: https://nodejs.org/"; exit 1; }
node scripts/setup.mjs
