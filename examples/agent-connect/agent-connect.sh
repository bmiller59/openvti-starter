#!/usr/bin/env bash
# Agent connect, hands on: pair the vta-agent-memory plugin (the AI agent, run inside Claude Code) with the Keyring
# phone app against this kit's lab VTA, then chat with it from the phone. One run, one folder, removed on stop.
#
#   agent-connect.sh start [--up] [--keep] [--granter-did DID] [--d63]
#       install the pinned plugin binary (checksum checked), pair it with your phone, open Claude Code with the channel
#       flag. Ctrl-C, closing Claude, SIGTERM and errors all end in the same cleanup. --up first runs the lab
#       (npm run up -- --tunnel). --keep leaves the run folder (it holds the agent's keys) for you to look at.
#   agent-connect.sh stop [--keep] [--down]
#       stop everything this example started and remove its folder. Safe to run twice, from any terminal. The lab is left
#       alone unless you pass --down (npm run down, which deletes the lab's volumes).
#   agent-connect.sh status
#       what is running, what files exist, and what stop would remove. Changes nothing.
#   agent-connect.sh vta-config check|set DID|clear
#       the lab VTA's [hcp] management_client line: needed below 0.97.0, must not be there from 0.97.0.
#
# Settings: plugin.pin (the plugin release, checksums) and .env.example (everything optional). DEV ONLY, like the rest of
# the kit: the agent's keys are plain files in the run folder.
set -uo pipefail

# AC_* are test hooks (a fake repo root, a file:// release, a pin file). Ignored unless a test turns them on.
if [ "${AGENT_CONNECT_TEST:-}" != 1 ]; then unset AC_ROOT AC_BASE_URL AC_GIT_URL AC_PIN_FILE; fi
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="${AC_ROOT:-$(cd "$HERE/../.." && pwd)}"
umask 077
REAL_HOME="$HOME" # the run redirects HOME later; the removal guard must still know the real one

say() { printf '%s\n' "$*"; }
err() { printf 'agent-connect: %s\n' "$*" >&2; }
die() { err "$*"; exit 1; }

# ---- settings -----------------------------------------------------------------------------------------------------------
# Environment wins, then .env in this folder, then plugin.pin. Only known keys are read from the files (never sourced).
PIN_FILE="${AC_PIN_FILE:-$HERE/plugin.pin}"
file_get() { # file key
  [ -f "$1" ] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n 1
}
setting() { # key -> environment, then .env, then plugin.pin
  local v="${!1:-}"
  [ -n "$v" ] || v="$(file_get "$HERE/.env" "$1")"
  [ -n "$v" ] || v="$(file_get "$PIN_FILE" "$1")"
  printf '%s' "$v"
}
PLUGIN_REPO="$(setting PLUGIN_REPO)"
PLUGIN_VERSION="$(setting PLUGIN_VERSION)"
PINNED_REPO="$(file_get "$PIN_FILE" PLUGIN_REPO)"
PINNED_VERSION="$(file_get "$PIN_FILE" PLUGIN_VERSION)"
D63="${AGENT_CONNECT_D63:-$(file_get "$HERE/.env" AGENT_CONNECT_D63)}"
RUN="${AGENT_CONNECT_DIR:-$(file_get "$HERE/.env" AGENT_CONNECT_DIR)}"
RUN="${RUN:-${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/agent-connect-$(id -u)}"
case "$RUN" in /*) ;; *) die "AGENT_CONNECT_DIR must be an absolute path (got: $RUN)." ;; esac
case "/$RUN/" in */../*) die "AGENT_CONNECT_DIR must not contain '..' (got: $RUN)." ;; esac
MARKER_FILE=".agent-connect-run"
CLEANED=0

# ---- run folder safety -----------------------------------------------------------------------------------------------------
# We only ever delete a folder that carries our marker file and is owned by us, and never a short or system path.
safe_to_remove() {
  case "$RUN" in "" | "/" | "$HOME" | "$REAL_HOME" | "$ROOT" | "$HERE") return 1 ;; esac
  [ "$(printf '%s' "$RUN" | tr -cd '/' | wc -c)" -ge 2 ] || return 1
  [ -d "$RUN" ] && [ ! -L "$RUN" ] && [ -f "$RUN/$MARKER_FILE" ] && [ -O "$RUN" ]
}

# ---- processes -------------------------------------------------------------------------------------------------------------
# Everything the run starts inherits AGENT_CONNECT_RUN=<run folder>, so it can be found by that marker even after its
# parent has gone (a plain process-tree walk misses re-parented children).
run_pids() {
  local p env_file
  if [ -d /proc/self ]; then
    for env_file in /proc/[0-9]*/environ; do
      p="${env_file#/proc/}"; p="${p%/environ}"
      [ "$p" = "$$" ] || [ "$p" = "$BASHPID" ] && continue
      grep -qzxF "AGENT_CONNECT_RUN=$RUN" "$env_file" 2>/dev/null && printf '%s\n' "$p"
    done
  else
    pgrep -f "$RUN" 2>/dev/null | grep -vx -e "$$" -e "$BASHPID"
  fi
  return 0
}
stop_pids() { # TERM, a few seconds' grace, then KILL; returns when none is left
  local pids i
  pids="$(run_pids)"
  [ -n "$pids" ] || return 0
  # shellcheck disable=SC2086
  kill -TERM $pids 2>/dev/null
  for i in 1 2 3 4 5 6 7 8 9 10; do
    pids="$(run_pids)"; [ -n "$pids" ] || return 0
    sleep 0.5
  done
  # shellcheck disable=SC2086
  kill -KILL $pids 2>/dev/null
  sleep 0.2
  return 0
}

runner_pid() { cat "$RUN/runner.pid" 2>/dev/null; }
pid_running() { kill -0 "$1" 2>/dev/null && case "$(ps -o stat= -p "$1" 2>/dev/null)" in Z* | "") return 1 ;; esac; } # a zombie is not running
# The pid file can outlive a SIGKILLed runner and the pid can be reused: only a process that is this script counts.
runner_alive() { local p; p="$(runner_pid)"; [ -n "$p" ] && pid_running "$p" && case "$(ps -o args= -p "$p" 2>/dev/null)" in *agent-connect.sh*) return 0 ;; esac; return 1; }

# ---- cleanup (idempotent; runs on every way out) ------------------------------------------------------------------------------
KEEP=0
DOWN=0
cleanup() {
  local rc=$?
  trap - EXIT INT TERM HUP
  [ "$CLEANED" = 1 ] && return "$rc"
  CLEANED=1
  cd "$ROOT" 2>/dev/null || cd / # never stand inside the folder being removed
  stop_pids
  [ -d "$RUN" ] || return "$rc"
  if safe_to_remove; then
    if [ "$KEEP" = 1 ] || [ -f "$RUN/keep" ]; then
      say "kept $RUN (it holds the agent's keys and Claude Code's sign-in in plain files). 'agent-connect.sh stop' removes it."
    else
      rm -rf "$RUN" && say "removed $RUN"
    fi
  else
    err "left $RUN alone: it is not a run folder of this example (no marker, or not yours)."
  fi
  return "$rc"
}

# ---- the lab (this repo's own commands) ------------------------------------------------------------------------------------------
lab_env() { # key -> value from the repo's .env (written by npm run up)
  [ -f "$ROOT/.env" ] || return 0
  sed -n "s/^$1=//p" "$ROOT/.env" | tail -n 1 | tr -d "\"'"
}
compose_project() { printf '%s' "${COMPOSE_PROJECT_NAME:-$(basename "$ROOT" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9_-')}"; }
lab_compose() { docker compose -p "$(compose_project)" "$@"; }
vta_version() {
  local v="${VTA_VERSION:-$(file_get "$HERE/.env" VTA_VERSION)}"
  [ -n "$v" ] || v="$(cd "$ROOT" && node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync("pins.json","utf8")).vti.vta.version)' 2>/dev/null)"
  printf '%s' "$v"
}
# 0 if $1 >= $2 (dotted numbers)
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n 1)" = "$2" ]; }
CONFIG_IN_VTA=/var/lib/vta/config.toml
mgmt_line() { # prints the line (empty: absent); returns 2 when the VTA container cannot be read
  command -v docker >/dev/null 2>&1 || return 2
  lab_compose exec -T vta sh -c "grep -E '^[[:space:]]*management_client[[:space:]]*=' $CONFIG_IN_VTA || true" 2>/dev/null || return 2
}
valid_did() { [[ "$1" =~ ^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$ ]]; }

cmd_vta_config() {
  local sub="${1:-check}" ver line rc
  ver="$(vta_version)"
  [ -n "$ver" ] || die "cannot tell the lab VTA's version: set VTA_VERSION (see .env.example)."
  case "$sub" in
    check)
      line="$(mgmt_line)"; rc=$?
      if [ "$rc" = 2 ]; then say "VTA $ver: could not read the lab VTA's config (is the lab up? docker compose ps)."; return 0; fi
      if version_ge "$ver" 0.97.0; then
        if [ -n "$line" ]; then say "VTA $ver: the config has '$line'. From 0.97.0 that line must not be there: run 'agent-connect.sh vta-config clear'."; return 1; fi
        say "VTA $ver: no [hcp] management_client line, as it should be (0.97.0 and later)."
      else
        if [ -z "$line" ]; then say "VTA $ver: no [hcp] management_client line. Below 0.97.0 it is needed once the phone is linked: 'agent-connect.sh vta-config set <the phone's DID>' (npm run agent-connect:link -- list shows it)."; return 1; fi
        say "VTA $ver: the config has '$line' (needed below 0.97.0)."
      fi ;;
    set)
      version_ge "$ver" 0.97.0 && die "VTA $ver is 0.97.0 or later: it must NOT have an [hcp] management_client line, so 'set' is refused."
      valid_did "${2:-}" || die "usage: agent-connect.sh vta-config set <DID> (did:method:id, the phone's admin DID)."
      lab_compose exec -T vta sh -s -- "$2" "$CONFIG_IN_VTA" <<'EOS' || die "could not edit the VTA's config."
d="$1"; f="$2"
if grep -q '^[[:space:]]*management_client[[:space:]]*=' "$f"; then
  sed -i "s|^[[:space:]]*management_client[[:space:]]*=.*|management_client = \"$d\"|" "$f"
elif grep -q '^\[hcp\]' "$f"; then
  sed -i "/^\[hcp\]/a management_client = \"$d\"" "$f"
else
  printf '\n[hcp]\nmanagement_client = "%s"\n' "$d" >> "$f"
fi
EOS
      lab_compose restart vta >/dev/null || die "edited the config but could not restart the VTA: docker compose restart vta."
      say "VTA $ver: management_client set to $2 and the VTA restarted." ;;
    clear)
      line="$(mgmt_line)"; rc=$?
      [ "$rc" != 2 ] || die "could not read the lab VTA's config (is the lab up?)."
      [ -n "$line" ] || { say "VTA $ver: no management_client line to remove."; return 0; }
      lab_compose exec -T vta sh -s -- "$CONFIG_IN_VTA" <<'EOS' || die "could not edit the VTA's config."
sed -i '/^[[:space:]]*management_client[[:space:]]*=/d' "$1"
EOS
      lab_compose restart vta >/dev/null || die "removed the line but could not restart the VTA: docker compose restart vta."
      say "VTA $ver: management_client line removed and the VTA restarted." ;;
    *) die "usage: agent-connect.sh vta-config check|set DID|clear" ;;
  esac
}

# ---- install: the plugin binary, checksum checked, fail closed -------------------------------------------------------------------
target_triple() {
  local os arch
  os="$(uname -s)"; arch="$(uname -m)"
  case "$os/$arch" in
    Linux/x86_64) echo x86_64-unknown-linux-gnu ;;
    Linux/aarch64 | Linux/arm64) echo aarch64-unknown-linux-gnu ;;
    Darwin/arm64) echo aarch64-apple-darwin ;;
    Darwin/x86_64) echo x86_64-apple-darwin ;;
    *) return 1 ;;
  esac
}
sha256_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
fetch() { # url dest
  local proto="=https"; [ -n "${AC_BASE_URL:-}" ] && proto="=https,file"
  curl -fsSL --proto "$proto" --max-time 300 --retry 2 -o "$2" "$1"
}
install_binary() { # -> $RUN/bin/vta-agent-memory
  local triple asset base want got pinned=0
  triple="$(target_triple)" || die "no prebuilt plugin binary for $(uname -s)/$(uname -m) (Linux and macOS, x86_64 and arm64)."
  asset="vta-agent-memory-$triple.tar.gz"
  base="${AC_BASE_URL:-https://github.com/$PLUGIN_REPO/releases/download/$PLUGIN_VERSION}"
  mkdir -p "$RUN/bin" "$RUN/dl"
  fetch "$base/$asset" "$RUN/dl/$asset" || die "could not download $base/$asset"
  if [ "$PLUGIN_REPO" = "$PINNED_REPO" ] && [ "$PLUGIN_VERSION" = "$PINNED_VERSION" ]; then
    want="$(file_get "$PIN_FILE" "SHA256_$triple")"; pinned=1
    [ -n "$want" ] || die "plugin.pin has no checksum for $triple."
  else
    err "NOTE: $PLUGIN_REPO $PLUGIN_VERSION is not the pinned release; its checksum comes from the release's own SHA256SUMS."
    fetch "$base/SHA256SUMS" "$RUN/dl/SHA256SUMS" || die "could not download $base/SHA256SUMS"
    want="$(awk -v a="$asset" '$2 == a || $2 == "*" a { print $1 }' "$RUN/dl/SHA256SUMS" | head -n 1)"
    [ -n "$want" ] || die "SHA256SUMS has no entry for $asset."
  fi
  got="$(sha256_of "$RUN/dl/$asset")"
  if [ "$got" != "$want" ]; then
    rm -f "$RUN/dl/$asset"
    die "CHECKSUM MISMATCH for $asset: expected $want, got $got. Nothing was installed."
  fi
  tar -xzf "$RUN/dl/$asset" -C "$RUN/bin" vta-agent-memory || die "could not unpack $asset."
  chmod 755 "$RUN/bin/vta-agent-memory"
  rm -rf "$RUN/dl"
  say "plugin $PLUGIN_VERSION: checksum ok ($([ "$pinned" = 1 ] && echo "pinned in plugin.pin" || echo "from the release's SHA256SUMS")), installed in the run folder only."
}
install_plugin_source() { # the marketplace claude installs from: the tagged checkout, commit checked when pinned
  local url="${AC_GIT_URL:-https://github.com/$PLUGIN_REPO}" want got
  git clone -q --depth 1 --branch "$PLUGIN_VERSION" "$url" "$RUN/plugin" || die "could not clone $url at $PLUGIN_VERSION."
  if [ "$PLUGIN_REPO" = "$PINNED_REPO" ] && [ "$PLUGIN_VERSION" = "$PINNED_VERSION" ]; then
    want="$(file_get "$PIN_FILE" PLUGIN_COMMIT)"; got="$(git -C "$RUN/plugin" rev-parse HEAD)"
    [ "$got" = "$want" ] || die "tag $PLUGIN_VERSION points at $got, not the pinned $want. Nothing was installed."
  fi
}

# ---- environment for everything the run starts ----------------------------------------------------------------------------------
export_run_env() {
  mkdir -p "$RUN/home" "$RUN/project" "$RUN/claude"
  export AGENT_CONNECT_RUN="$RUN"
  export HOME="$RUN/home" XDG_CONFIG_HOME="$RUN/home/.config" XDG_DATA_HOME="$RUN/home/.local/share"
  export XDG_STATE_HOME="$RUN/home/.local/state" XDG_CACHE_HOME="$RUN/home/.cache"
  export CLAUDE_CONFIG_DIR="$RUN/claude"
  export VTA_AGENT_MEMORY_CONFIG="$RUN/config.json" VTA_AGENT_MEMORY_BIN="$RUN/bin/vta-agent-memory"
  export VTI_SECURE_STORE=file # keys go to files inside the run folder, never to the desktop keychain
}

# Run a command with the terminal as its input and wait in a way a signal can interrupt.
run_child() {
  "$@" <&0 &
  local c=$! rc
  wait "$c"; rc=$?
  while [ "$rc" -ge 128 ] && kill -0 "$c" 2>/dev/null; do wait "$c"; rc=$?; done
  return "$rc"
}

# ---- commands ------------------------------------------------------------------------------------------------------------------
cmd_start() {
  local up=0 granter="" arg vta_url vta_did
  while [ $# -gt 0 ]; do
    arg="$1"; shift
    case "$arg" in
      --up) up=1 ;;
      --keep) KEEP=1 ;;
      --d63) D63=1 ;;
      --granter-did) granter="${1:-}"; shift || true ;;
      *) die "unknown option for start: $arg" ;;
    esac
  done
  for t in curl tar git node claude; do command -v "$t" >/dev/null 2>&1 || die "$t is not on PATH."; done

  if [ -e "$RUN" ]; then
    if runner_alive; then die "a run is already going (pid $(runner_pid), $RUN). 'agent-connect.sh stop' first."; fi
    err "found the leftovers of a run that did not end cleanly; removing them first."
    safe_to_remove || die "$RUN exists but is not a run folder of this example; move it away."
    stop_pids; rm -rf "$RUN"
  fi

  if [ "$up" = 1 ]; then
    say "starting the lab: npm run up -- --tunnel (public Cloudflare quick tunnels; docs/MODES.md)"
    (cd "$ROOT" && npm run up -- --tunnel) || die "npm run up -- --tunnel failed; nothing of the example was started."
  fi
  vta_url="$(lab_env VTA_URL)"; vta_did="$(lab_env VTA_DID)"
  [ -n "$vta_url" ] && [ -n "$vta_did" ] || die "no lab found (VTA_URL and VTA_DID are not in $ROOT/.env). Start it: npm run up -- --tunnel (or start --up)."
  case "$vta_url" in
    https://*) ;;
    *) die "the lab VTA is at $vta_url. A phone cannot reach it and local mode has no mediator, which pairing needs. Use tunnel mode: npm run down, then npm run up -- --tunnel." ;;
  esac
  curl -s -o /dev/null --max-time 10 "$vta_url/.well-known/did.jsonl" || die "cannot reach the lab VTA at $vta_url (tunnel URLs change every run: npm run tunnel:probe)."
  cmd_vta_config check || true

  mkdir -p "$RUN" || die "cannot create $RUN."
  : >"$RUN/$MARKER_FILE"
  export AGENT_CONNECT_RUN="$RUN"
  echo $$ >"$RUN/runner.pid"
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP

  say "run folder: $RUN (removed when this ends)"
  install_binary
  install_plugin_source
  export_run_env
  cd "$RUN/project" || die "cannot enter $RUN/project."
  (claude plugin marketplace add "$RUN/plugin" >/dev/null && claude plugin install vta-agent-memory@vta-agent-memory --scope project >/dev/null) \
    || die "could not add the plugin to Claude Code (claude plugin marketplace add / install)."

  local pair=(pair --vta-did "$vta_did" --notice-file "$RUN/notice")
  if [ "${D63:-0}" = 1 ]; then pair+=(--d63)
  elif [ -n "$granter" ]; then pair+=(--granter-did "$granter")
  else err "NOTE: no --granter-did, so the agent cannot chat with the phone. Give the phone's admin DID (npm run agent-connect:link -- list), or use --d63 with a Keyring build that reads it."
  fi
  say ""
  say "Pairing. In Keyring: AI agents, Connect an agent. Scan the code below, type the number it shows, approve."
  say "(Ctrl-C here ends everything and removes the run folder.)"
  run_child "$RUN/bin/vta-agent-memory" "${pair[@]}" || die "pairing did not finish; nothing is left running."
  say ""
  say "Paired. Opening Claude Code with the plugin's channel on. Ask it something, or message it from the phone."
  say "Closing Claude Code (or Ctrl-C, or 'agent-connect.sh stop' from another terminal) ends the run."
  # Not in a subshell: bash only runs a trapped signal's handler once a foreground subshell ends, and `wait` is what it can interrupt.
  run_child claude --dangerously-load-development-channels plugin:vta-agent-memory@vta-agent-memory
  local rc=$?
  say "If you paired: the agent's entry on the lab VTA and its row in Keyring stay until you revoke it in Keyring (AI agents, the agent, Revoke) or take the lab down (stop --down)."
  return "$rc"
}

cmd_stop() {
  local arg p i
  while [ $# -gt 0 ]; do
    arg="$1"; shift
    case "$arg" in --keep) KEEP=1 ;; --down) DOWN=1 ;; *) die "unknown option for stop: $arg" ;; esac
  done
  if [ -d "$RUN" ] && safe_to_remove; then
    [ "$KEEP" = 1 ] && : >"$RUN/keep" # the runner's own cleanup reads this
    if runner_alive; then
      p="$(runner_pid)"
      kill -TERM "$p" 2>/dev/null
      for i in $(seq 1 30); do pid_running "$p" || break; sleep 0.5; done
    fi
    cleanup
    say "stopped."
  else
    [ -e "$RUN" ] && err "$RUN exists but is not a run folder of this example; left alone."
    stop_pids
    say "nothing to stop."
  fi
  if [ "$DOWN" = 1 ]; then
    say "taking the lab down: npm run down (deletes its volumes)"
    (cd "$ROOT" && npm run down) || die "npm run down failed."
  fi
  return 0
}

cmd_status() {
  local pids p
  say "run folder:  $RUN $([ -e "$RUN" ] && echo "(exists)" || echo "(absent)")"
  if [ -e "$RUN" ]; then
    if runner_alive; then say "runner:      pid $(runner_pid), running"; else say "runner:      not running ($([ -f "$RUN/runner.pid" ] && echo "its pid file is stale: leftovers" || echo "no pid file"))"; fi
    say "contents:    $(cd "$RUN" 2>/dev/null && ls -A | tr '\n' ' ')"
  fi
  pids="$(run_pids)"
  if [ -n "$pids" ]; then
    say "processes of this run:"
    for p in $pids; do say "  $p $(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null | cut -c1-100)"; done
  else
    say "processes of this run: none"
  fi
  if command -v docker >/dev/null 2>&1; then
    say "lab (not started or stopped by this example unless you pass --up / --down):"
    lab_compose ps --format '  {{.Service}} {{.State}}' 2>/dev/null | sed 's/^$//' || true
  fi
  if [ -e "$RUN" ]; then say "stop would: end the processes above and remove $RUN. It leaves the lab alone (stop --down takes it down)."
  else say "stop would: do nothing."; fi
  return 0
}

main() {
  local sub="${1:-help}"; shift || true
  case "$sub" in
    start) cmd_start "$@" ;;
    stop) cmd_stop "$@" ;;
    status) cmd_status "$@" ;;
    vta-config) cmd_vta_config "$@" ;;
    help | -h | --help) sed -n '2,/^set -uo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//' ;;
    *) die "unknown command: $sub (start, stop, status, vta-config, help)" ;;
  esac
}
main "$@"
