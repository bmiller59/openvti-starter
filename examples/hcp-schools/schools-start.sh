#!/bin/bash
# Both demo schools: Round Rock High School on :8788 and Riverside STEM Academy on :8789, each calling the developer
# kit's HCP library in its own process (no helper program). Needs Node 20+ and `npm install` run here once (the kit is
# a local path dependency for now: package.json).
# Stop them with ./schools-stop.sh (the sites close the library's connections; a kept grant stays in the sealed store).
# visits/identity-* hold each school's key, the key its records are sealed under and the sealed grants, so a restart
# takes a grant back: visits/ is git-ignored. Never share or commit it.
# SCHOOL_TRACE=1 ./schools-start.sh adds the "What is happening" sidebar to both schools' pages (off by default; README).
# HCP_SITE_ALLOW_PRIVATE=1 lets the library reach a VTA or mediator on a private name (a local lab);
# HCP_SITE_ALLOW_INSECURE=1 also allows plain http.
S="$(cd "$(dirname "$0")" && pwd)"
cd "$S/hcp-site"
mkdir -p "$S/visits/identity-roundrock" "$S/visits/identity-riverside"
chmod 700 "$S/visits/identity-roundrock" "$S/visits/identity-riverside"
for n in roundrock lincoln riverside; do # lincoln: a site started before the rename
  if [ -f "$S/visits/$n.pid" ] && kill -0 "$(cat "$S/visits/$n.pid")" 2>/dev/null; then
    echo "schools-start: $n is already running (pid $(cat "$S/visits/$n.pid")); run ./schools-stop.sh first"; exit 1
  fi
done
[ -d "$S/node_modules/@vta-developer-kit/hcp" ] && [ -d "$S/node_modules/@vta-developer-kit/interface" ] || { echo "schools-start: run npm install in $S first (it links the developer kit's library)"; exit 2; }
# With ANTHROPIC_API_KEY in the environment, a Claude model (SCHOOL_FILL_MODEL, default claude-haiku-5-5) reads the
# notes into each form. Without it, the rules fill the form.
if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
  echo "form fill: Claude model (${SCHOOL_FILL_MODEL:-claude-haiku-5-5}), the rules as fallback"
else
  echo "form fill: the rules (no ANTHROPIC_API_KEY)"
fi
SCHOOL_PURPOSE_URI="urn:openvti-starter:purpose:transfer-enrollment" SCHOOL_PURPOSE_TEXT="Transfer enrollment: your name, grade and courses" HCP_SITE_PORT=8788 HCP_SITE_IDENTITY=$S/visits/identity-roundrock nohup node server.mjs > $S/visits/roundrock.log 2>&1 &
echo $! > $S/visits/roundrock.pid
SCHOOL_NAME="Riverside STEM Academy" SCHOOL_PROGRAM="Summer Robotics Program · June 2027" SCHOOL_INITIALS="RS" SCHOOL_COLOR="#1d3c78" SCHOOL_ACCENT="#7fd3f7" SCHOOL_TOWN="Riverside, Oregon" SCHOOL_FIELDS="name,grade,activities,awards" SCHOOL_PURPOSE_URI="urn:openvti-starter:purpose:summer-program-application" SCHOOL_PURPOSE_TEXT="Summer program application: your name, grade, activities and awards" \
HCP_SITE_PORT=8789 HCP_SITE_IDENTITY=$S/visits/identity-riverside nohup node server.mjs > $S/visits/riverside.log 2>&1 &
echo $! > $S/visits/riverside.pid
for i in $(seq 1 20); do curl -s -m 2 -o /dev/null http://127.0.0.1:8789/ && curl -s -m 2 -o /dev/null http://127.0.0.1:8788/ && break; sleep 0.5; done
for p in 8788 8789; do echo "$p: $(curl -s -m 3 http://127.0.0.1:$p/ | grep -o -E '<title>[^<]*</title>')"; done
