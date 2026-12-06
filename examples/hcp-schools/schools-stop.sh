#!/bin/bash
# Stop the sites schools-start.sh started: SIGTERM, so each stops its CLI and removes its visit folders. Safe to run twice.
S="$(cd "$(dirname "$0")" && pwd)"
for n in lincoln riverside; do
  f="$S/visits/$n.pid"
  [ -f "$f" ] || continue
  pid="$(cat "$f")"
  if [ -n "$pid" ] && grep -q 'server.mjs' "/proc/$pid/cmdline" 2>/dev/null; then
    kill -TERM "$pid"
    for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    kill -0 "$pid" 2>/dev/null && echo "schools-stop: $n (pid $pid) is still running" || echo "schools-stop: $n stopped"
  fi
  rm -f "$f"
done
