#!/bin/bash
# Both demo schools without Docker: Round Rock High School on :8788 and Riverside STEM Academy on :8789.
# Needs Node 20+ and vta-agent-memory (built with hcp) on PATH, or HCP_SITE_PLUGIN set to it.
# Stop them with ./schools-stop.sh (the sites stop their CLI and remove the visit folders).
# Each visit's home folder holds that visit's own keys, and visits/identity-* keep each school's HCP identity key between
# visits: visits/ is git-ignored. Never share or commit it.
# SCHOOL_TRACE=1 ./schools-start.sh adds the "What is happening" sidebar to both schools' pages (off by default; README).
S="$(cd "$(dirname "$0")" && pwd)"
cd "$S/hcp-site"
mkdir -p "$S/visits/roundrock" "$S/visits/riverside" "$S/visits/identity-roundrock" "$S/visits/identity-riverside"
for n in roundrock lincoln riverside; do # lincoln: a site started before the rename
  if [ -f "$S/visits/$n.pid" ] && kill -0 "$(cat "$S/visits/$n.pid")" 2>/dev/null; then
    echo "schools-start: $n is already running (pid $(cat "$S/visits/$n.pid")); run ./schools-stop.sh first"; exit 1
  fi
done
M="${HCP_SITE_MEDIATOR_DID:-did:webvh:QmVeszezSFYBaALnaTpwAasz7C29Hgah7U6EeQWyazBUq5:dids.ic3.dev:ic3-mediator}"
P="${HCP_SITE_PLUGIN:-$(command -v vta-agent-memory)}"
[ -x "$P" ] || { echo "schools-start: set HCP_SITE_PLUGIN to vta-agent-memory (built with hcp)"; exit 2; }
# With ANTHROPIC_API_KEY in the environment, a Claude model (SCHOOL_FILL_MODEL, default claude-haiku-5-5) reads the
# notes into each form; it needs the SDK (npm install here, once). Without it, the rules fill the form.
if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
  [ -d "$S/node_modules/@anthropic-ai/sdk" ] || { echo "schools-start: ANTHROPIC_API_KEY is set: run npm install in $S first"; exit 2; }
  echo "form fill: Claude model (${SCHOOL_FILL_MODEL:-claude-haiku-5-5}), the rules as fallback"
else
  echo "form fill: the rules (no ANTHROPIC_API_KEY)"
fi
SCHOOL_PURPOSE_TEXT="Transfer enrollment: your name, grade and courses" SCHOOL_EXPIRES=7200 HCP_SITE_PORT=8788 HCP_SITE_PLUGIN=$P HCP_SITE_HOME=$S/visits/roundrock HCP_SITE_IDENTITY=$S/visits/identity-roundrock HCP_SITE_MEDIATOR_DID=$M nohup node server.mjs > $S/visits/roundrock.log 2>&1 &
echo $! > $S/visits/roundrock.pid
SCHOOL_NAME="Riverside STEM Academy" SCHOOL_PROGRAM="Summer Robotics Program · June 2027" SCHOOL_INITIALS="RS" SCHOOL_COLOR="#1d3c78" SCHOOL_ACCENT="#7fd3f7" SCHOOL_TOWN="Riverside, Oregon" SCHOOL_FIELDS="name,grade,activities,awards" SCHOOL_PURPOSE_TEXT="Summer program application: your name, grade, activities and awards" SCHOOL_EXPIRES=7200 \
HCP_SITE_PORT=8789 HCP_SITE_PLUGIN=$P HCP_SITE_HOME=$S/visits/riverside HCP_SITE_IDENTITY=$S/visits/identity-riverside HCP_SITE_MEDIATOR_DID=$M nohup node server.mjs > $S/visits/riverside.log 2>&1 &
echo $! > $S/visits/riverside.pid
for i in $(seq 1 20); do curl -s -m 2 -o /dev/null http://127.0.0.1:8789/ && curl -s -m 2 -o /dev/null http://127.0.0.1:8788/ && break; sleep 0.5; done
for p in 8788 8789; do echo "$p: $(curl -s -m 3 http://127.0.0.1:$p/ | grep -o -E '<title>[^<]*</title>')"; done
