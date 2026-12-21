#!/bin/zsh
set -eu
cd -- "${0:A:h}"
export PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH
if [[ ! -d node_modules ]]; then npm ci --no-audit --no-fund; fi
mkdir -p build
if [[ ! -x build/monitor-panel || src/Monitor.swift -nt build/monitor-panel ]]; then
  swiftc -module-cache-path build/swift-cache src/Monitor.swift -o build/monitor-panel
fi
node src/local.mjs &
backend=$!
panel=0
function stop_owned() {
  if (( panel > 0 )); then kill "$panel" 2>/dev/null || true; fi
  kill "$backend" 2>/dev/null || true
  wait "$backend" 2>/dev/null || true
}
trap stop_owned EXIT
trap 'exit 0' INT TERM
for i in {1..60}; do
  kill -0 "$backend" 2>/dev/null || exit 1
  if curl --max-time 1 -fs "http://127.0.0.1:${MONITOR_PORT:-17433}/api/v1/overview" -o /dev/null; then break; fi
  sleep .5
done
kill -0 "$backend" 2>/dev/null || exit 1
build/monitor-panel &
panel=$!
wait "$panel"
