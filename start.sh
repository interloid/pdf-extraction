#!/usr/bin/env sh
# Start backend + frontend on macOS / Linux. App: http://localhost:5173
cd "$(dirname "$0")"
exec node scripts/dev.mjs
