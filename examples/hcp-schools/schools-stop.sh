#!/bin/bash
# Stop the sites schools-start.sh started: SIGTERM, so each closes the library's connections and exits (a kept grant stays in its sealed store). Safe to run twice.
# A pid file is only trusted when the process is a hcp-site server.mjs on that school's port; otherwise nothing is killed.
S="$(cd "$(dirname "$0")" && pwd)"
# Each school's port. A function, not `declare -A`: macOS ships bash 3.2, which has no associative arrays.
# lincoln: the first school's name before it became Round Rock, so a site started under that name still stops.
port_of() {
  case "$1" in
    riverside) echo 8789 ;;
    *) echo 8788 ;; # roundrock, lincoln
  esac
}

# Succeeds when $1 is a running `node server.mjs` for port $2.
is_site() {
  local pid="$1" port="$2"
  if [ -r "/proc/$pid/cmdline" ]; then # Linux
    tr '\0' ' ' < "/proc/$pid/cmdline" | grep -q 'server\.mjs' || return 1
    # The environment is readable for our own processes; when it is not, the command line has to do.
    if [ -r "/proc/$pid/environ" ]; then
      tr '\0' '\n' < "/proc/$pid/environ" | grep -qx "HCP_SITE_PORT=$port" || return 1
    fi
    return 0
  fi
  ps -p "$pid" -o command= 2>/dev/null | grep -q 'server\.mjs' # macOS and others: the command line only
}

for n in roundrock lincoln riverside; do
  f="$S/visits/$n.pid"
  [ -f "$f" ] || continue
  pid="$(cat "$f")"
  if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
    echo "schools-stop: $n is not running"
  elif ! is_site "$pid" "$(port_of "$n")"; then
    echo "schools-stop: pid $pid ($n) is not this example's site, or cannot be identified here; left alone. Stop it by hand." >&2
    continue # keep the pid file: nothing was done
  else
    kill -TERM "$pid"
    for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    if kill -0 "$pid" 2>/dev/null; then
      echo "schools-stop: $n (pid $pid) is still running" >&2
      continue
    fi
    echo "schools-stop: $n stopped"
  fi
  rm -f "$f"
done
