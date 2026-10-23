#!/bin/bash
# Starts the BUILT app (run `npm run build` first) with a throwaway token and probes the operator panel the way the public sees it:
#   1) through Cloudflare (adds the secret header), with the token available so the session itself is attacked too
#   2) going straight to the origin (no header): the operator area must not exist at all
# Fails (exit 1) if any way in is found. Used by CI; also: npm run security:probe
set -u
cd "$(dirname "$0")/.."
PORT="${PROBE_PORT:-3155}"
export DATA_DIR="$(mktemp -d)" PORT NODE_ENV=production
export ADMIN_TOKEN="probe-operator-token-$(date +%s)-$RANDOM-Zq8w" SESSION_SECRET="probe-session-secret-0123456789abcdefghij" CF_ORIGIN_SECRET="probe-origin-secret-0123456789"
node node_modules/next/dist/bin/next start -p "$PORT" > "$DATA_DIR/server.log" 2>&1 &
SERVER=$!
cleanup() { kill "$SERVER" 2>/dev/null; pkill -f "^next-server" 2>/dev/null; rm -rf "$DATA_DIR"; }
trap cleanup EXIT
for _ in $(seq 1 60); do curl -s -o /dev/null "http://localhost:$PORT/about" && break; sleep 1; done
curl -s -o /dev/null "http://localhost:$PORT/about" || { echo "the app did not start"; tail -20 "$DATA_DIR/server.log"; exit 1; }
echo "##### 1) through Cloudflare, with the operator token"
VIA_CF_SECRET="$CF_ORIGIN_SECRET" OPERATOR_TOKEN="$ADMIN_TOKEN" node scripts/probe-operator.mjs "http://localhost:$PORT"; r1=$?
echo; echo "##### 2) straight to the origin, no token"
node scripts/probe-operator.mjs "http://localhost:$PORT"; r2=$?
[ $r1 -eq 0 ] && [ $r2 -eq 0 ]
