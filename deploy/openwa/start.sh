#!/bin/sh
set -eu
node /opt/openwa/relay.mjs &
relay=$!
node /opt/openwa/node_modules/@open-wa/wa-automate/dist/cli.cjs --config /opt/openwa/wa.config.mjs &
gateway=$!
trap 'kill "$relay" "$gateway" 2>/dev/null || true; wait' EXIT
trap 'exit 143' TERM INT
# If either process fails, stop the other rather than silently losing ingress.
while kill -0 "$relay" 2>/dev/null && kill -0 "$gateway" 2>/dev/null; do sleep 1; done
exit 1
