#!/bin/sh
# First boot: phase 1 (mint a setup did:key), wait for the VTA grant and the DID template (`npm run oidc:up` does both),
# phase 2 (`vti-oidc-provider setup --from`), one demo client, the allow list. Later boots just serve.
# DEV ONLY: plaintext secrets, http, a made-up issuer name. Same shape as vtc-entrypoint.sh.
set -eu

PORT="${OIDC_PORT:-18443}"
HOST="${OIDC_ISSUER_HOST:-oidc-lab.test}"
DIR=${OIDC_DIR:-/var/lib/oidc}
CONFIG=$DIR/provider.toml
KEY=$DIR/setup-key.json
CTX=oidc-provider
mkdir -p "$DIR"

if [ ! -f "$CONFIG" ]; then
  [ -f "$KEY" ] || vti-oidc-provider setup --setup-key-out "$KEY" --context "$CTX"
  until wget -qO /tmp/vta.jsonl "http://localhost:${VTA_PORT:-8100}/.well-known/did.jsonl"; do sleep 2; done
  VTA_DID=$(grep -o '"id":"did:[^"#]*"' /tmp/vta.jsonl | head -1 | sed 's/"id":"\(.*\)"/\1/')
  : > "$DIR/allow.toml"
  OLDIFS=$IFS; IFS=,
  for d in ${OIDC_ALLOW_DIDS:-}; do [ -n "$d" ] && printf '[[allow]]\ndid = "%s"\n\n' "$d" >> "$DIR/allow.toml"; done
  IFS=$OLDIFS
  cat > /tmp/setup.toml <<TOML
config_path    = "$CONFIG"
data_dir       = "$DIR/data"
vta_did        = "$VTA_DID"
setup_key_file = "$KEY"
public_url     = "https://$HOST"
service_name   = "Starter sign-in demo"
listen         = "0.0.0.0:$PORT"
allow_file     = "$DIR/allow.toml"

[secrets]
backend = "plaintext"
allow_plaintext = true
TOML
  # A registered DID-hosting server publishes the provider's DID log; top-level keys must come before [secrets].
  [ -z "${OIDC_WEBVH_SERVER:-}" ] || sed -i "1i webvh_server   = \"$OIDC_WEBVH_SERVER\"" /tmp/setup.toml
  echo "waiting for the VTA grant and the template; retrying phase 2 every 5s" >&2
  # The state is in memory, so a restarted container (a reboot, \`docker restart\`) has a new setup key that nobody has
  # granted yet. The provider's own error names \`pnm\`, which this starter does not use: say what works here.
  until vti-oidc-provider setup --from /tmp/setup.toml; do
    echo "Not set up yet. If \`npm run oidc:up\` is running, this clears in a few seconds. If this container restarted (for example after a reboot), its earlier state is gone: on the host, run \`npm run oidc:up\` again. Ignore any \`pnm\` command above." >&2
    sleep 5
  done
  # One demo client (app-1) whose secret is shown once: keep the digest in provider.toml and the secret in client.json
  # (read by `npm run oidc:up` for the demo school page; dev only).
  OUT=$(vti-oidc-provider clients new-secret --client-id app-1)
  SECRET=$(printf '%s\n' "$OUT" | sed -n 's/.*client_secret = \([^ ]*\).*/\1/p' | head -1)
  DIGEST=$(printf '%s\n' "$OUT" | sed -n 's/.*client_secret_sha256 = "\{0,1\}\([0-9a-f]\{64\}\).*/\1/p' | head -1)
  [ -n "$SECRET" ] && [ -n "$DIGEST" ] || { echo "could not read the client secret from: $OUT" >&2; exit 1; }
  RU="${OIDC_REDIRECT_URI:-https://app-1.$HOST/callback}"
  cat >> "$CONFIG" <<TOML

[[clients]]
client_id = "app-1"
client_secret_sha256 = "$DIGEST"
redirect_uris = ["$RU"]
app_name = "Round Rock Academy"
TOML
  # The published port reaches the provider from the Docker bridge, not from 127.0.0.1: trust private ranges (dev only).
  sed -i 's|^trusted_proxies = \[\]|trusted_proxies = ["127.0.0.1/32", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]|' "$CONFIG"
  printf '{"clientId":"app-1","secret":"%s","redirectUri":"%s"}\n' "$SECRET" "$RU" > "$DIR/client.json"
  # Your own apps: extra [[clients]] tables from the host file named by OIDC_CLIENTS_FILE (digests only, no secrets; an
  # empty mount when unset). Read on first boot only: after changing it, `npm run oidc:down && npm run oidc:up`.
  [ ! -s /oidc-clients.toml ] || { printf '\n'; cat /oidc-clients.toml; } >> "$CONFIG"
  vti-oidc-provider check --config "$CONFIG"
fi

exec vti-oidc-provider serve --config "$CONFIG"
